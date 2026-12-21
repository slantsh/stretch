import { starters } from './starter-exercises.js';
import { cleanBands, comboKg, LB, hitTarget, isAssisted, isBandNote, makeCombo, nextCombo, sameWeight, toHevyExercise, toHevyWorkoutExercise, usesWeight, withShort } from './bands.js';
import { flag, parseNote, unflag } from './parse.js';
import { compile, DEFAULT_FORMULA } from '../public/formula.js';

class UserError extends Error { status = 400; }
const FREE_LIMIT = 7;
const REPEAT_MS = 2 * 60_000;
const ROUTINES_MS = 60_000;
const KEEP = 200;

/** Adds to a Map as its newest entry and drops the oldest ones, so it can't grow for as long as the server runs. */
export function remember(map, key, value, max = KEEP) {
  map.delete(key);
  map.set(key, value);
  while (map.size > max) map.delete(map.keys().next().value);
}
const noteOk = n => typeof n === 'string' && n.length <= 10_000;
const check = fn => { try { return fn(); } catch (e) { throw new UserError(e.message); } };
/** Ignores word order, spacing and plurals, so "Band Pull Apart" equals "Pullaparts (Band)". */
export const norm = s => [...s.toLowerCase().split(/[^a-z0-9]+/).map(w => w.replace(/(?<!s)s$/, '')).join('')].sort().join('');

/** One of these exists per logged-in user. */
export function createApp({ hevy, store, demo }) {
  let cache = null;
  let queue = Promise.resolve();
  let checking = null;
  const failed = new Map(); // workout id -> why its automatic update didn't work
  const attempted = new Map(), notInHevy = new Map();
  const myBands = () => withShort(store.get('bands', []));

  async function templates(refresh = false) {
    if (refresh || !cache || Date.now() - cache.at > 3600_000) cache = { at: Date.now(), list: await hevy.templates() };
    return cache.list;
  }
  // Routines are kept for a minute, so moving around the app doesn't ask Hevy again. Saving checks the live version anyway.
  let routineList = null; // { at, promise }
  function loadRoutines(fresh = false) {
    const age = routineList ? Date.now() - routineList.at : Infinity;
    // The home page asks twice at once, and both can use the same answer.
    if (age < (fresh ? 2000 : ROUTINES_MS)) return routineList.promise;
    const mine = { at: Date.now(), promise: hevy.routines() };
    const forget = () => { if (routineList === mine) routineList = null; };
    mine.promise.catch(forget);
    setTimeout(forget, ROUTINES_MS).unref();
    routineList = mine;
    return mine.promise;
  }
  const typesById = async () => new Map((await templates()).map(t => [t.id, t.type]));

  /** Writes run one at a time, so two quick taps can't overwrite each other. */
  function inOrder(fn) {
    const run = queue.then(fn);
    queue = run.catch(() => {});
    return run;
  }

  /** The bands for each set. A combo is ignored once the weight no longer matches what's in Hevy. */
  function bandsFor(saved, e, i, type) {
    const ex = saved?.exercises[i];
    const fits = ex?.templateId === e.exercise_template_id && ex.sets.length === e.sets.length;
    return e.sets.map((s, si) => {
      const bands = fits ? ex.sets[si] : [];
      return bands.length && (!usesWeight(type) || sameWeight(comboKg(bands), s.weight_kg ?? 0)) ? bands : [];
    });
  }

  /** Remembers the version dealt with, so a workout only comes back if it's edited again. Keeps the latest 200. */
  function setHandled(id, updatedAt, routineId = null, isPrivate = null) {
    const { [id]: old, ...others } = store.get('handled', {});
    store.set('handled', Object.fromEntries([...Object.entries(others), [id, { updatedAt, routineId: routineId ?? old?.routineId ?? null, isPrivate: isPrivate ?? old?.isPrivate ?? null }]].slice(-KEEP)));
  }

  /**
   * Automatic updates are on unless turned off (stored as null). Private is the default because it can't
   * expose a workout that was meant to be hidden. They start once there are bands, for workouts from then on.
   */
  function autoSetting() {
    const saved = store.get('auto', undefined);
    if (saved !== undefined) return saved;
    const auto = { visibility: 'private', since: Date.now() };
    if (store.get('bands', []).length) store.set('auto', auto);
    return auto;
  }

  const notesOf = e => e.pinned_notes?.map(n => n.content) ?? (e.notes ? [e.notes] : []);
  const withNotes = (e, notes) => ({ ...e, pinned_notes: notes.map(content => ({ content })) });
  const unflagAll = text => text.split('\n').map(unflag).join('\n');
  const withoutFlags = e => withNotes(e, notesOf(e).map(unflagAll));
  /** Swaps the note Stretch read for the rewritten one, and leaves any other notes alone. */
  function rewrite(e, text) {
    const { own } = readNotes(e, myBands()), notes = notesOf(e), isRead = n => isBandNote(n) !== own;
    const at = notes.findIndex(isRead), clean = unflagAll(text).trim();
    return withNotes(e, notes.flatMap((n, i) => (i === at ? [clean] : isRead(n) ? [] : [n])).filter(Boolean));
  }

  /** What the notes say was used. The user's own words win over the plan Stretch wrote in the routine. */
  function readNotes(e, owned) {
    const notes = notesOf(e), types = e.sets.map(s => s.type);
    const read = own => {
      const result = parseNote(notes.filter(n => isBandNote(n) !== own).join('\n'), owned, types);
      if (!result) return null;
      // The same notes with ! at the start of exactly the lines that need fixing.
      let row = 0;
      const tag = n => n.split('\n').map(l => (result.flagged.includes(row++) ? flag(unflag(l)) : l)).join('\n');
      const tagged = notes.map(n => (isBandNote(n) !== own ? tag(n) : n));
      return { ...result, own, tagged, note: tagged.filter(n => isBandNote(n) !== own).join('\n') };
    };
    return read(true) ?? read(false) ?? { tagged: notes };
  }

  /** Of these workouts, the ones whose notes give different weights or can't be read. */
  async function toUpdate(all) {
    const owned = myBands(), handled = store.get('handled', {}), flagged = store.get('flagged', {});
    const workouts = all.filter(w => handled[w.id]?.updatedAt !== w.updated_at);
    if (!workouts.length) return [];
    const load = async refresh => new Map((await templates(refresh)).map(t => [t.id, t]));
    let byId = await load();
    // An exercise made since the list was loaded: look once more. Deleted ones stay unknown, so don't keep asking.
    const unknown = workouts.flatMap(w => w.exercises.map(e => e.exercise_template_id)).filter(id => !byId.has(id) && !notInHevy.has(id));
    if (unknown.length) {
      byId = await load(true);
      for (const id of unknown) if (!byId.has(id)) remember(notInHevy, id, true);
    }
    return workouts.map(w => {
      const retag = {}; // exercise position -> its notes with the flags put right
      let read = false;
      const result = {
      id: w.id, title: w.title, start: w.start_time, updatedAt: w.updated_at, created: Date.parse(w.created_at ?? w.end_time), retag,
      exercises: w.exercises.flatMap((e, index) => {
        // Only band exercises, so a color in a barbell exercise's note can't change its weight.
        const t = byId.get(e.exercise_template_id);
        if (t?.equipment !== 'resistance_band' || !usesWeight(t.type)) return [];
        const clean = flagged[w.id] ? withoutFlags(e) : e;
        const { sets: found, note, problem, maybe = false, tagged } = readNotes(clean, owned);
        if (tagged.join('\n\n') !== notesOf(e).join('\n\n')) retag[index] = tagged;
        if (!found) return [];
        read = true;
        const sets = e.sets.map((s, i) => ({
          type: s.type, weightKg: s.weight_kg ?? null, reps: s.reps ?? null, seconds: s.duration_seconds ?? null,
          bands: problem || !found[i] ? [] : makeCombo(owned, found[i]),
        }));
        const differs = sets.some(s => s.bands.length && !sameWeight(comboKg(s.bands), s.weightKg ?? 0));
        return problem || differs ? [{ index, title: e.title, note, text: unflagAll(note), problem, maybe, sets }] : [];
      }),
      };
      // Everything already matches, so it's done. Otherwise changing a band's weight later would rewrite this old workout.
      if (read && !result.exercises.length && !Object.keys(retag).length) setHandled(w.id, w.updated_at, w.routine_id);
      return result;
    });
  }

  /** `changes` maps an exercise's position to one [{ id, count }] list per set. Empty lists keep the weight. */
  function saveWorkout({ workoutId, updatedAt, isPrivate, changes, notes: rewritten = {} }, { retag = null } = {}) {
    if (typeof workoutId !== 'string' || !workoutId || !changes || typeof changes !== 'object') throw new UserError('Invalid workout.');
    // Tested on a real account: leaving this out turned a private workout into "Followers", and the API doesn't say what it was.
    if (typeof isPrivate !== 'boolean') throw new UserError('Choose shared or private first.');
    if (!rewritten || typeof rewritten !== 'object' || Object.values(rewritten).some(n => !noteOk(n))) throw new UserError('That note is too long.');
    return inOrder(async () => {
      const [now, types] = await Promise.all([hevy.workout(workoutId), typesById()]);
      if (!now) throw new UserError("That workout isn't in Hevy anymore.");
      if (now.updated_at !== updatedAt) throw new UserError('This workout changed in Hevy. Open it again to get the latest version.');
      const owned = myBands();
      const bands = now.exercises.map((e, i) => {
        if (!(i in changes)) return null;
        if (!Array.isArray(changes[i]) || changes[i].length !== e.sets.length) throw new UserError('Invalid sets.');
        return check(() => changes[i].map(picks => makeCombo(owned, picks)));
      });
      // Only remove flags from workouts Stretch put them in, since a line can start with ! anyway.
      const flagged = store.get('flagged', {});
      const notes = (e, i) => (retag ? (retag[i] ? withNotes(e, retag[i]) : e) : flagged[workoutId] ? withoutFlags(e) : e);
      const final = now.exercises.map((e, i) => (i in rewritten ? rewrite(notes(e, i), rewritten[i]) : notes(e, i)));
      // The workout stays in the list until every unclear note is fixed or has bands picked for it.
      const equipment = new Map((await templates()).map(t => [t.id, t.equipment]));
      const stillOpen = final.some((e, i) => equipment.get(e.exercise_template_id) === 'resistance_band'
        && usesWeight(types.get(e.exercise_template_id)) && !bands[i]?.some(b => b.length) && readNotes(withoutFlags(e), owned).problem);
      const saved = await hevy.updateWorkout(workoutId, {
        title: now.title, description: now.description ?? null, start_time: now.start_time, end_time: now.end_time, is_private: isPrivate,
        exercises: final.map((e, i) => toHevyWorkoutExercise(e, types.get(e.exercise_template_id), bands[i])),
      });
      const { [workoutId]: _, ...others } = flagged;
      store.set('flagged', Object.fromEntries([...Object.entries(others), ...(stillOpen && (retag || flagged[workoutId]) ? [[workoutId, Date.now()]] : [])].slice(-KEEP)));
      // Notes have gone missing after an update once, so record it when Hevy saves something else than it was sent.
      const same = (a, b) => JSON.stringify(a.map(n => n.trim())) === JSON.stringify(b.map(n => n.trim()));
      if (saved?.exercises?.some((e, i) => final[i] && !same(notesOf(e), notesOf(final[i])))) console.error(`Hevy saved different notes than it was sent, workout ${workoutId}`);
      const version = saved?.updated_at ?? (await hevy.workout(workoutId)).updated_at;
      setHandled(workoutId, stillOpen ? null : version, now.routine_id, isPrivate);
      return { version };
    });
  }

  async function runAuto() {
    const auto = store.get('auto', null);
    if (!auto) return [];
    const fresh = (await hevy.recentWorkouts(1)).filter(w => Date.parse(w.created_at ?? w.end_time) >= auto.since);
    const updated = [], began = Date.now();
    for (const w of fresh.length ? await toUpdate(fresh) : []) {
      const clear = w.exercises.filter(e => !e.problem);
      if (!clear.length && !Object.keys(w.retag).length) continue;
      const changes = Object.fromEntries(clear.map(e => [e.index, e.sets.map(s => s.bands.map(({ id, count }) => ({ id, count })))]));
      // Don't repeat a change on the version it made or failed on, or within 2 minutes whatever Hevy reports.
      // A later edit that needs the same change again, like red to blue and back, does go through.
      const attempt = JSON.stringify([w.id, clear.map(e => [e.index, e.sets.map(s => comboKg(s.bands))]), w.retag]);
      const last = attempted.get(attempt);
      if (last && (last.version === w.updatedAt || Date.now() - last.at < REPEAT_MS)) continue;
      // The setting may have changed while waiting on Hevy.
      const now = store.get('auto', null);
      if (!now) break;
      try {
        const { version } = await saveWorkout({ workoutId: w.id, updatedAt: w.updatedAt, isPrivate: store.get('handled', {})[w.id]?.isPrivate ?? now.visibility === 'private', changes },
          { retag: w.retag });
        remember(attempted, attempt, { version, at: Date.now() });
        failed.delete(w.id);
      } catch (e) {
        if (e.status === 401 || e.status === 429) throw e;
        if (!(e instanceof UserError) && !e.uncertain) remember(attempted, attempt, { version: w.updatedAt, at: Date.now() }); // sending the same thing again won't help
        remember(failed, w.id, e.message);
        console.error(`Couldn't update ${w.id} automatically: ${e.message}`);
        continue;
      }
      if (!clear.length) continue;
      store.set('last-auto', { title: w.title, start: w.start, at: Date.now() });
      if (!demo) console.log(`Updated ${w.title}, ${Math.round((Date.now() - Date.parse(w.updatedAt)) / 1000)}s after Hevy had it (our part took ${Date.now() - began} ms)`);
      updated.push(w.title);
    }
    return updated;
  }

  return {
    state: () => ({ demo, username: store.username(), unit: store.get('unit', 'lb'), bands: myBands(), range: store.get('range', false), formula: store.get('formula', DEFAULT_FORMULA), auto: autoSetting()?.visibility ?? null, lastAuto: store.get('last-auto', null) }),

    /** With `range`, each band's weight comes from its range through the formula, worked out in the person's unit. */
    saveBands(list, { range = store.get('range', false), formula = store.get('formula', DEFAULT_FORMULA) } = {}) {
      formula = String(formula ?? '').trim();
      const f = range ? check(() => compile(formula)) : null, k = store.get('unit', 'lb') === 'lb' ? LB : 1;
      const bands = check(() => cleanBands(list, f && ((min, max) => f(min / k, max / k) * k)));
      store.set('bands', bands);
      store.set('range', Boolean(range));
      if (f) store.set('formula', formula);
      autoSetting();
      return { bands, range: Boolean(range), formula: store.get('formula', DEFAULT_FORMULA) };
    },

    saveUnit(unit) {
      if (unit !== 'lb' && unit !== 'kg') throw new UserError('Unit must be lb or kg.');
      store.set('unit', unit);
      return { unit };
    },

    async routines(fresh) {
      const [list, types] = await Promise.all([loadRoutines(fresh), typesById()]);
      const plans = store.get('plans', {});
      return {
        routines: list.map(r => ({
          id: r.id, title: r.title, updatedAt: r.updated_at,
          exercises: (r.exercises ?? []).map((e, i) => {
            const type = types.get(e.exercise_template_id), bands = bandsFor(plans[r.id], e, i, type);
            return {
              title: e.title, tracksWeight: usesWeight(type),
              sets: e.sets.map((s, si) => ({ type: s.type, weightKg: s.weight_kg ?? null, reps: s.reps ?? null, repRange: s.rep_range ?? null, seconds: s.duration_seconds ?? null, bands: bands[si] })),
            };
          }),
        })),
      };
    },

    /** `changes` maps an exercise's position to its bands: one [{ id, count }] list per set. */
    saveRoutine({ routineId, updatedAt, changes }) {
      if (typeof routineId !== 'string' || !routineId || !changes || typeof changes !== 'object') throw new UserError('Invalid routine.');
      return inOrder(async () => {
        routineList = null;
        const [now, types] = await Promise.all([hevy.routine(routineId), typesById()]);
        if (!now) throw new UserError("That routine isn't in Hevy anymore.");
        // Hevy replaces the whole routine, so never build on a version the user hasn't seen.
        if (now.updated_at !== updatedAt) throw new UserError('This routine changed in Hevy. Open it again to get the latest version.');

        const owned = myBands(), plans = store.get('plans', {});
        const bands = now.exercises.map((e, i) => {
          if (!(i in changes)) return null;
          if (!Array.isArray(changes[i]) || changes[i].length !== e.sets.length) throw new UserError('Invalid sets.');
          return check(() => changes[i].map(picks => makeCombo(owned, picks)));
        });
        const type = e => types.get(e.exercise_template_id);
        await hevy.updateRoutine(routineId, {
          title: now.title, folder_id: now.folder_id ?? null,
          exercises: now.exercises.map((e, i) => toHevyExercise(e, type(e), bands[i])),
        });
        routineList = null;
        const old = plans[routineId];
        store.set('plans', {
          ...plans,
          [routineId]: {
            exercises: now.exercises.map((e, i) => ({
              templateId: e.exercise_template_id,
              at: bands[i] ? Date.now() : old?.exercises[i]?.at ?? 0,
              sets: bands[i] ?? bandsFor(old, e, i, type(e)),
            })),
          },
        });
        return {};
      });
    },

    /** Workouts whose notes give different weights than Hevy has. Nothing changes until the user saves. */
    async review() {
      // Do the automatic ones first, so opening the app never shows work it was about to do.
      await this.autoUpdate();
      const auto = store.get('auto', null), handled = store.get('handled', {}), workouts = (await toUpdate(await hevy.recentWorkouts())).filter(w => w.exercises.length);
      return {
        workouts: workouts.map(({ retag, created, ...w }) => ({
          ...w,
          // What Stretch last set on this workout, else the last choice made, else the automatic setting.
          isPrivate: handled[w.id]?.isPrivate ?? store.get('last-private', null) ?? (auto ? auto.visibility === 'private' : null),
          why: failed.get(w.id) ?? (w.exercises.some(e => e.problem && !e.maybe) ? 'Needs fixing' : w.exercises.some(e => e.maybe) ? 'A note mentions a band' : auto && created < auto.since ? 'Finished before automatic updates were on' : null),
        })),
      };
    },

    async saveWorkout(body) {
      const result = await saveWorkout(body);
      store.set('last-private', body.isPrivate);
      return result;
    },

    /** True while someone is probably fixing a flagged note: Hevy doesn't announce edits, so they're checked for often. */
    isFixing: () => Object.values(store.get('flagged', {})).some(at => Date.now() - at < 2 * 3600_000),

    /** Asks Hevy for something small, which notices when someone has disconnected Stretch there. */
    checkConnection: () => hevy.user(),

    /** What a note being rewritten would do. Changes nothing. */
    readNote({ note, types }) {
      if (!noteOk(note) || !Array.isArray(types) || types.length > 100) throw new UserError('That note is too long.');
      const owned = myBands();
      const read = parseNote(unflagAll(note), owned, types);
      return {
        problem: read ? read.problem : 'No bands in this note.',
        sets: types.map((_, i) => (read && !read.problem && read.sets[i] ? makeCombo(owned, read.sets[i]) : [])),
      };
    },

    /** Leaves a workout as it is, and takes any flags Stretch put in its notes back out. */
    async ignoreWorkout({ workoutId, updatedAt }) {
      if (typeof workoutId !== 'string' || typeof updatedAt !== 'string') throw new UserError('Invalid workout.');
      let version = updatedAt;
      if (store.get('flagged', {})[workoutId]) {
        // Flags are only written by automatic updates, which record the visibility they set.
        const isPrivate = store.get('handled', {})[workoutId]?.isPrivate ?? true;
        ({ version } = await saveWorkout({ workoutId, updatedAt, isPrivate, changes: {} }));
        const { [workoutId]: _, ...others } = store.get('flagged', {});
        store.set('flagged', others);
      }
      setHandled(workoutId, version);
      return {};
    },

    /** `visibility` is what automatic updates set, since Hevy doesn't say what it was. Null turns them off. */
    saveAuto(visibility) {
      if (![null, 'public', 'private'].includes(visibility)) throw new UserError('Choose off, shared or private.');
      // Only workouts finished from now on. Older ones always wait for the user.
      store.set('auto', visibility && { visibility, since: store.get('auto', null)?.since ?? Date.now() });
      return { auto: visibility };
    },

    /** Updates the clear exercises of new workouts, and flags the note lines that need fixing. */
    autoUpdate() {
      // The timer and opening the app can ask at the same moment.
      checking ??= runAuto().finally(() => { checking = null; });
      return checking;
    },
    /** Exercises where the last workout hit every target, with the next combo to use. */
    async next(fresh) {
      const plans = store.get('plans', {}), owned = myBands(), handled = store.get('handled', {});
      if (!Object.keys(plans).length) return { next: [] };
      const [routines, workouts, types] = await Promise.all([loadRoutines(fresh), hevy.recentWorkouts(), typesById()]);
      const next = [];
      for (const r of routines.filter(x => plans[x.id])) {
        const last = workouts.filter(w => (w.routine_id ?? handled[w.id]?.routineId) === r.id).sort((a, b) => Date.parse(b.start_time) - Date.parse(a.start_time))[0];
        if (!last) continue;
        const left = [...last.exercises];
        r.exercises.forEach((e, i) => {
          const at = left.findIndex(x => x.exercise_template_id === e.exercise_template_id);
          if (at < 0) return;
          const [performed] = left.splice(at, 1);
          const type = types.get(e.exercise_template_id), bands = bandsFor(plans[r.id], e, i, type);
          // Reps-only exercises don't record a weight, so only count workouts done after the bands were set.
          if (!usesWeight(type) && Date.parse(last.start_time) < plans[r.id].exercises[i].at) return;
          const results = hitTarget(e.sets, performed.sets, bands, type);
          if (!results) return;
          // Warm-ups stay as they are. Working sets each move up from their own combo.
          const moved = bands.map((b, si) => (e.sets[si].type === 'warmup' ? b : nextCombo(owned, b, { lighter: isAssisted(type) })));
          if (moved.some(b => !b)) return;
          const first = e.sets.findIndex(s => s.type !== 'warmup');
          next.push({
            routineId: r.id, updatedAt: r.updated_at, routine: r.title, exercise: e.title, index: i,
            results, from: bands[first], to: moved[first],
            sets: moved.map(b => b.map(({ id, count }) => ({ id, count }))),
          });
        });
      }
      return { next };
    },

    /** Always asks Hevy, so "In Hevy" is true right now. Free accounts can only have 7 custom exercises. */
    async exercises() {
      const [list, user] = await Promise.all([templates(true), hevy.user()]);
      const titles = new Set(list.map(t => norm(t.title)));
      return {
        exercises: starters.map(s => ({ key: s.key, title: s.title, muscle: s.muscle, added: titles.has(norm(s.title)) })),
        room: user.is_pro === false ? Math.max(0, FREE_LIMIT - list.filter(t => t.is_custom).length) : null,
      };
    },

    /** Adds them one by one. If Hevy stops partway, reports what was added and why it stopped. */
    addExercises(keys) {
      const wanted = Array.isArray(keys) ? starters.filter(s => keys.includes(s.key)) : [];
      if (!wanted.length) throw new UserError('Pick at least one exercise.');
      return inOrder(async () => {
        // Look again first: Hevy can't delete exercises through the API, so avoid duplicates.
        const titles = new Set((await templates(true)).map(t => norm(t.title)));
        cache = null;
        const added = [];
        for (const s of wanted) {
          try {
            if (!titles.has(norm(s.title))) await hevy.createExercise(s);
          } catch (e) {
            if (!added.length || !e.status) throw e;
            return { added, error: e.message };
          }
          added.push(s.key);
        }
        // Don't take Hevy's word for it: look at the list again.
        const now = new Set((await templates(true)).map(t => norm(t.title)));
        const missing = wanted.filter(x => !now.has(norm(x.title)));
        if (!missing.length) return { added };
        return { added: added.filter(k => !missing.some(x => x.key === k)), error: `Hevy accepted ${missing.map(x => x.title).join(', ')}, but doesn't list it yet. Check again in a few minutes.` };
      });
    },
  };
}
