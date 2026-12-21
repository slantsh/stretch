import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createHmac } from 'node:crypto';
import { readWebhook } from '../lib/webhook.js';
import { clientAddress, createLimit } from '../lib/limit.js';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { bandNote, cleanBands, comboKg, comboLabel, hitTarget, LB, nextCombo, toHevyExercise, toHevyWorkoutExercise } from '../lib/bands.js';
import { compile, DEFAULT_FORMULA } from '../public/formula.js';
import { starters } from '../lib/starter-exercises.js';
import { demoData, demoTransport } from '../lib/demo.js';
import { Hevy, HevyError, limitTransport } from '../lib/hevy.js';
import { openStore } from '../lib/store.js';
import { createApp, norm, remember } from '../lib/app.js';
import { createOAuth, oauthTransport } from '../lib/oauth.js';

function userStore(id = 'u1', store = openStore(':memory:', 'secret')) {
  store.saveUser(id, id);
  return store.forUser(id);
}
function setup() {
  const calls = [], inner = demoTransport(), store = userStore();
  for (const [k, v] of Object.entries(demoData())) store.set(k, v);
  const hevy = new Hevy((m, p, b) => { calls.push(`${m} ${p.split('?')[0]}`); return inner(m, p, b); });
  return { app: createApp({ hevy, store, demo: true }), calls, hevy, store };
}
const count = (calls, c) => calls.filter(x => x === c).length;
const [yellow, red, green, blue] = demoData().bands;
const use = (b, n = 1) => ({ id: b.id, name: b.name, color: b.color, weightKg: b.weightKg, count: n });
const picks = (...bands) => bands.map(b => ({ id: b.id, count: 1 }));

test('bands add up and are spelled out', () => {
  assert.ok(Math.abs(comboKg([use(red), use(yellow, 2)]) - 40 * LB) < 0.001);
  assert.equal(comboLabel([use(red), use(yellow, 2)]), 'Red + 2× Yellow');
  assert.equal(bandNote([[use(red)], [use(red)]]), 'Bands: Red');
  assert.equal(bandNote([[use(red)], [use(red)], [use(blue)]]), 'Bands:\nRed\nRed\nBlue');
  assert.equal(bandNote([[use(red)], [], [use(red)]]), 'Bands:\nRed\n-\nRed');
  assert.ok(!bandNote([[], []]));
});

test('the next combo is the smallest real step, using only owned bands', () => {
  const owned = [yellow, red, green];
  assert.equal(comboLabel(nextCombo(owned, [use(yellow)])), 'Red');
  assert.equal(comboLabel(nextCombo([yellow, red, green, blue], [use(yellow), use(red)])), 'Blue');
  assert.equal(comboLabel(nextCombo(owned, [use(yellow), use(red)])), 'Yellow + Green');
  assert.equal(nextCombo(owned, owned.map(b => use(b))), null);
  assert.equal(comboLabel(nextCombo([{ ...yellow, qty: 2 }], [use(yellow)])), '2× Yellow');
  assert.equal(comboLabel(nextCombo(owned, [use(green)], { lighter: true })), 'Red');
  assert.equal(nextCombo(owned, [use(yellow)], { lighter: true }), null);
});

test('targets only count at the planned weight, for every working set', () => {
  const plan = [{ type: 'warmup', reps: 5 }, { type: 'normal', rep_range: { start: 8, end: 12 } }, { type: 'normal', reps: 10 }];
  const bands = [[], [use(red)], [use(red)]], kg = 20 * LB;
  const w = (a, b, weight_kg = kg) => [{ type: 'normal', reps: a, weight_kg }, { type: 'normal', reps: b, weight_kg }];
  assert.deepEqual(hitTarget(plan, w(12, 10), bands, 'weight_reps'), [12, 10]);
  assert.equal(hitTarget(plan, w(11, 10), bands, 'weight_reps'), null);
  assert.equal(hitTarget(plan, w(12, 10, 5), bands, 'weight_reps'), null);
  assert.equal(hitTarget(plan, w(12, 10).slice(1), bands, 'weight_reps'), null);
  assert.equal(hitTarget([{ type: 'normal' }], w(12, 10), [[use(red)]], 'weight_reps'), null);
});

test('saving bands changes only the weights and the band note', () => {
  const e = {
    title: 'Row', index: 0, exercise_template_id: 'D1', superset_id: 2, rest_seconds: 75,
    notes: 'a b', pinned_notes: [{ id: '1', content: 'Elbows in' }, { id: '2', content: 'Bands: Blue' }, { id: '3', content: 'Slow' }],
    sets: [{ index: 0, type: 'normal', weight_kg: 1, reps: null, rep_range: { start: 8, end: 12 }, distance_meters: 5, duration_seconds: 6, custom_metric: 7 }, { index: 1, type: 'dropset', weight_kg: 3, reps: 9 }],
  };
  const out = toHevyExercise(e, 'weight_reps', [[use(red)], []]);
  assert.deepEqual(out.pinned_notes, [{ content: 'Elbows in' }, { content: 'Slow' }, { content: 'Bands:\nRed\n-' }]);
  assert.equal(out.notes, undefined);
  assert.deepEqual([out.superset_id, out.rest_seconds], [2, 75]);
  assert.deepEqual(out.sets[0], { type: 'normal', weight_kg: comboKg([use(red)]), reps: null, distance_meters: 5, duration_seconds: 6, custom_metric: 7, rep_range: { start: 8, end: 12 } });
  assert.equal(out.sets[1].weight_kg, 3);
  assert.equal(toHevyExercise(e, 'weight_reps', null).pinned_notes.length, 3);
  assert.equal(toHevyExercise(e, 'distance_duration', [[use(red)], []]).sets[0].weight_kg, 1);
});

test('sets without a rep target leave the rep range out, because Hevy rejects an empty one', () => {
  const send = rep_range => toHevyExercise({ exercise_template_id: 'D1', pinned_notes: [], sets: [{ type: 'normal', weight_kg: 1, reps: null, rep_range }] }, 'weight_reps', [[use(red)]]).sets[0];
  for (const empty of [null, undefined, { start: null, end: null }]) assert.equal('rep_range' in send(empty), false);
  assert.deepEqual(send({ start: 8, end: 12 }).rep_range, { start: 8, end: 12 });
});

test('invalid bands are rejected', () => {
  assert.throws(() => cleanBands([{ id: 'a', name: 'Red', color: 'red', weightKg: 1, qty: 1 }]), /color/);
  assert.throws(() => cleanBands([{ id: 'a', name: 'Red', color: '#ff0000', weightKg: 0, qty: 1 }]), /weight/);
});

test('a band range becomes one weight through the formula', () => {
  assert.equal(compile(DEFAULT_FORMULA)(10, 15), 12.5);
  assert.equal(compile('max')(10, 15), 15);
  assert.equal(compile('(min + max) × 0,5')(10, 20), 15);
  assert.equal(compile('-min + 2*max')(10, 15), 20);
  for (const bad of ['', 'min +', 'avg', '(min', 'max)', 'process.exit()', 'min max']) assert.throws(() => compile(bad), /formula can use/);
});

test('in range mode every band needs a range, and its weight comes from the formula', () => {
  const b = (minKg, maxKg) => ({ id: 'a', name: 'Red', color: '#ff0000', weightKg: 1, minKg, maxKg, qty: 1 });
  const mid = (min, max) => (min + max) / 2;
  assert.equal(cleanBands([b(4, 6)], mid)[0].weightKg, 5);
  assert.throws(() => cleanBands([b(6, 4)], mid), /lowest first/);
  assert.throws(() => cleanBands([b(null, 4)], mid), /range/);
  assert.throws(() => cleanBands([b(4, 6)], () => -1), /no usable weight/);
  assert.equal(cleanBands([b(4, 6)])[0].weightKg, 1, 'single mode keeps the typed weight');
  assert.deepEqual([cleanBands([b(4, 6)])[0].minKg, cleanBands([b(4, 6)])[0].maxKg], [4, 6], 'and remembers the range');
});

test('saving ranges works the formula out in the person\'s unit and remembers the choice', () => {
  const { app, store } = setup();
  store.set('unit', 'lb');
  const band = { id: 'a', name: 'Red', color: '#ff0000', minKg: 10 * LB, maxKg: 15 * LB, qty: 1 };
  assert.equal(Math.round(app.saveBands([band], { range: true }).bands[0].weightKg / LB * 100) / 100, 12.5);
  assert.equal(Math.round(app.saveBands([band], { range: true, formula: 'min + 2' }).bands[0].weightKg / LB * 100) / 100, 12);
  assert.deepEqual([app.state().range, app.state().formula], [true, 'min + 2']);
  assert.throws(() => app.saveBands([band], { range: true, formula: 'avg' }), /formula can use/);
  assert.equal(app.state().formula, 'min + 2', 'a bad formula changes nothing');
  assert.equal(app.saveBands([{ ...band, weightKg: 1 }], { range: false }).range, false);
});

test('bands get sensible shorthand, and clashes are refused', () => {
  const b = (name, short) => ({ id: name, name, short, color: '#000000', weightKg: 1, qty: 1 });
  const shorts = list => cleanBands(list).map(x => x.short);
  assert.deepEqual(shorts([b('Blue'), b('Black'), b('Red'), b('Brown')]), ['b', 'blk', 'r', 'brn']);
  assert.deepEqual(shorts([b('Heavy'), b('Huge'), b('Red', 'H')]), ['he', 'hu', 'h']);
  assert.throws(() => shorts([b('Blue', 'b'), b('Black', 'B')]), /can't both use/);
  assert.throws(() => shorts([b('Blue', 'red'), b('Red')]), /can't both use/);
  assert.throws(() => shorts([b('Blue', 'x')]), /already means/);
  assert.throws(() => shorts([b('Blue', 'b2')]), /up to 6 letters/);
});

test('assigning bands saves to Hevy and comes back', async () => {
  const { app, hevy } = setup();
  const [r] = (await app.routines()).routines;
  await app.saveRoutine({ routineId: r.id, updatedAt: r.updatedAt, changes: { 1: [picks(yellow, green), picks(blue)] } });
  const [after] = (await app.routines()).routines;
  assert.deepEqual(after.exercises[1].sets.map(s => comboLabel(s.bands)), ['Yellow + Green', 'Blue']);
  assert.deepEqual(after.exercises[0].sets.map(s => comboLabel(s.bands)), Array(3).fill('Yellow + Red'));
  assert.equal((await hevy.routine('R1')).exercises[1].pinned_notes[0].content, 'Bands:\nYellow + Green\nBlue');
});

test('a routine that changed in Hevy is never overwritten', async () => {
  const { app, calls } = setup();
  await assert.rejects(app.saveRoutine({ routineId: 'R1', updatedAt: 'old', changes: {} }), /changed in Hevy/);
  const [r] = (await app.routines()).routines;
  const save = () => app.saveRoutine({ routineId: r.id, updatedAt: r.updatedAt, changes: { 1: [picks(red), picks(red)] } });
  const results = await Promise.allSettled([save(), save()]);
  assert.deepEqual(results.map(x => x.status), ['fulfilled', 'rejected']);
  assert.equal(count(calls, 'PUT /v1/routines/R1'), 1);
});

test('bands you do not own are refused before Hevy is changed', async () => {
  const { app, calls } = setup();
  const [r] = (await app.routines()).routines;
  const save = p => app.saveRoutine({ routineId: r.id, updatedAt: r.updatedAt, changes: { 1: [p, p] } });
  await assert.rejects(save([{ id: 'r', count: 2 }]), /only have 1 Red/);
  await assert.rejects(save([{ id: 'zzz', count: 1 }]), /removed/);
  assert.equal(count(calls, 'PUT /v1/routines/R1'), 0);
});

test('a weight changed in Hevy drops its combo', async () => {
  const { app, hevy } = setup();
  const r = await hevy.routine('R1');
  r.exercises[0].sets[1].weight_kg = 50;
  for (const e of r.exercises) for (const x of e.sets) if (!x.rep_range) delete x.rep_range;
  await hevy.updateRoutine('R1', { title: r.title, exercises: r.exercises });
  const sets = (await app.routines()).routines[0].exercises[0].sets;
  assert.deepEqual(sets.map(s => s.bands.length), [2, 0, 2]);
});

test('a hit target suggests the next combo once', async () => {
  const { app } = setup();
  const { next } = await app.next();
  assert.equal(next.length, 1);
  assert.deepEqual([comboLabel(next[0].from), comboLabel(next[0].to), next[0].results], ['Yellow + Red', 'Blue', [12, 12, 12]]);
  await app.saveRoutine({ routineId: next[0].routineId, updatedAt: next[0].updatedAt, changes: { [next[0].index]: next[0].sets } });
  assert.deepEqual((await app.next()).next, []);
  assert.equal(comboLabel((await app.routines()).routines[0].exercises[0].sets[0].bands), 'Blue');
});

test('importing skips exercises Hevy already has', async () => {
  const { app, calls } = setup();
  await Promise.all([app.addExercises(['band-squat', 'band-shrug']), app.addExercises(['band-squat'])]);
  assert.equal(count(calls, 'POST /v1/exercise_templates'), 2);
  assert.deepEqual((await app.exercises()).exercises.filter(e => e.added).map(e => e.key).sort(), ['band-shrug', 'band-squat']);
  assert.throws(() => app.addExercises(['nope']), /at least one/);
});

test('an import Hevy stops partway reports what was added', async () => {
  let left = 1;
  const inner = demoTransport();
  const hevy = new Hevy(async (m, p, b) => {
    if (m === 'POST' && left-- <= 0) throw new HevyError('limit reached');
    return inner(m, p, b);
  });
  const app = createApp({ hevy, store: userStore(), demo: true });
  assert.deepEqual(await app.addExercises(['band-squat', 'band-shrug']), { added: ['band-shrug'], error: 'limit reached' });
  assert.deepEqual((await app.exercises()).exercises.filter(e => e.added).map(e => e.key), ['band-shrug']);
  await assert.rejects(app.addExercises(['band-squat']), /limit reached/);
});

test('notes set the weights, and nothing else changes', async () => {
  const { app, hevy } = setup();
  const before = await hevy.workout('W1');
  const [w] = (await app.review()).workouts;
  assert.deepEqual(w.exercises[0].sets.map(s => comboLabel(s.bands)), ['Red + Yellow', 'Red + Yellow', 'Red']);
  assert.match(w.exercises[1].problem, /own line/);
  assert.ok(w.exercises[1].sets.every(s => !s.bands.length));
  const changes = { 0: w.exercises[0].sets.map(s => s.bands.map(({ id, count }) => ({ id, count }))) };
  await assert.rejects(app.saveWorkout({ workoutId: w.id, updatedAt: w.updatedAt, changes }), /shared or private/);
  await app.saveWorkout({ workoutId: w.id, updatedAt: w.updatedAt, isPrivate: true, changes });
  const after = await hevy.workout('W1');
  assert.deepEqual(after.exercises[0].sets.map(s => Math.round(s.weight_kg / LB)), [30, 30, 20]);
  assert.deepEqual(after.exercises.map(e => e.sets.map(s => s.reps)), before.exercises.map(e => e.sets.map(s => s.reps)));
  assert.deepEqual(after.exercises.map(e => e.pinned_notes[0].content), before.exercises.map(e => e.pinned_notes[0].content));
  assert.deepEqual([after.start_time, after.end_time, after.title, after.is_private], [before.start_time, before.end_time, before.title, true]);
  assert.equal(after.exercises[1].sets[0].weight_kg, 0);
  assert.deepEqual((await app.review()).workouts.flatMap(x => x.exercises.map(e => e.index)), [1], 'the unclear one still waits');
  await assert.rejects(app.saveWorkout({ workoutId: w.id, updatedAt: w.updatedAt, isPrivate: true, changes }), /changed in Hevy/);
});

test('automatic updates fill in clear exercises and flag unclear lines until they are fixed', async () => {
  const { app, hevy, store, calls } = setup();
  const puts = () => count(calls, 'PUT /v1/workouts/W1');
  const lbs = async i => (await hevy.workout('W1')).exercises[i].sets.map(s => Math.round(s.weight_kg / LB));
  const note = async i => (await hevy.workout('W1')).exercises[i].pinned_notes[0].content;
  const edit = async (i, content) => { // as if typed in Hevy
    const w = await hevy.workout('W1');
    w.exercises[i].pinned_notes = [{ content }];
    await new Promise(r => setTimeout(r, 2));
    await hevy.updateWorkout('W1', { exercises: w.exercises });
  };
  assert.deepEqual(await app.autoUpdate(), []);
  app.saveAuto('private');
  assert.deepEqual(await app.autoUpdate(), [], 'finished before it was turned on');
  assert.equal(puts(), 0);

  store.set('auto', { visibility: 'private', since: 0 });
  assert.deepEqual(await app.autoUpdate(), ['Sample Arm Day']);
  assert.deepEqual([await lbs(0), await lbs(1)], [[30, 30, 20], [0, 0]]);
  assert.equal(await note(0), 'red + yellow\nred + yellow\njust red');
  assert.equal(await note(1), '! set 1 green, set 2 blue');
  assert.equal((await hevy.workout('W1')).is_private, true);
  const [open] = (await app.review()).workouts;
  assert.deepEqual(open.exercises.map(e => [e.index, e.note]), [[1, '! set 1 green, set 2 blue']]);
  let before = puts();
  assert.deepEqual(await app.autoUpdate(), []);
  assert.equal(puts(), before, 'nothing new to say');

  await edit(1, 'green\n! bleu\nkeep going!!');
  before = puts();
  await app.autoUpdate();
  assert.equal(puts(), before, 'still wrong and already flagged');
  await edit(1, 'green\n! blue, ok\nkeep going!!');
  assert.deepEqual(await app.autoUpdate(), ['Sample Arm Day']);
  assert.deepEqual(await lbs(1), [30, 40]);
  assert.equal(await note(1), 'green\nblue, ok\nkeep going!!');
  assert.deepEqual((await app.review()).workouts, []);
});

test('fixing a flagged workout in Stretch removes the flag', async () => {
  const { app, hevy, store } = setup();
  store.set('auto', { visibility: 'public', since: 0 });
  await app.autoUpdate();
  const [w] = (await app.review()).workouts;
  await app.saveWorkout({ workoutId: w.id, updatedAt: w.updatedAt, isPrivate: false, changes: { 1: [picks(green), picks(blue)] } });
  assert.equal((await hevy.workout('W1')).exercises[1].pinned_notes[0].content, 'set 1 green, set 2 blue');
  assert.deepEqual((await app.review()).workouts, []);
  assert.deepEqual(await app.autoUpdate(), []);
});

test('with automatic updates off, flags only show in Stretch', async () => {
  const { app, hevy, calls } = setup();
  app.saveAuto(null);
  await app.autoUpdate();
  assert.equal((await app.review()).workouts[0].exercises[1].note, '! set 1 green, set 2 blue');
  assert.equal((await hevy.workout('W1')).exercises[1].pinned_notes[0].content, 'set 1 green, set 2 blue');
  assert.equal(count(calls, 'PUT /v1/workouts/W1'), 0);
});

test('automatic updates start on and private once there are bands, and off stays off', () => {
  const root = openStore(':memory:', 'secret'), store = userStore('n', root);
  const app = createApp({ hevy: new Hevy(demoTransport()), store, demo: false });
  assert.equal(app.state().auto, 'private');
  assert.deepEqual(root.autoUsers(), [], 'nothing to do before bands are set up');
  const before = Date.now();
  app.saveBands(demoData().bands);
  assert.deepEqual(root.autoUsers(), ['n']);
  assert.ok(store.get('auto').since >= before, 'older workouts are left alone');
  app.saveAuto(null);
  app.saveBands(demoData().bands);
  assert.equal(app.state().auto, null);
  assert.deepEqual(root.autoUsers(), []);
});

test('a choice made during setup is kept', () => {
  const store = userStore(), app = createApp({ hevy: new Hevy(demoTransport()), store, demo: false });
  app.saveAuto('public');
  app.saveBands(demoData().bands);
  assert.equal(app.state().auto, 'public');
});

test('opening Stretch does the automatic updates first, and says why the rest wait', async () => {
  const { app, store, hevy } = setup();
  app.saveAuto('private');
  assert.equal((await app.review()).workouts[0].why, 'Needs fixing');
  const w = await hevy.workout('W1');
  w.exercises[1].pinned_notes = [{ content: 'green\nblue' }];
  await hevy.updateWorkout('W1', { exercises: w.exercises });
  assert.equal((await app.review()).workouts[0].why, 'Finished before automatic updates were on');
  store.set('auto', { visibility: 'private', since: 0 });
  assert.deepEqual((await app.review()).workouts, []);
  assert.equal(app.state().lastAuto.title, 'Sample Arm Day');
});

test('a failed automatic update says why, and a lost connection is tried again', async () => {
  let error = new HevyError('Hevy returned an error (400): nope');
  const inner = demoTransport(), store = userStore();
  store.set('bands', demoData().bands); store.set('auto', { visibility: 'private', since: 0 });
  let puts = 0;
  const hevy = new Hevy((m, p, b) => { if (m === 'PUT') { puts++; if (error) throw error; } return inner(m, p, b); });
  const app = createApp({ hevy, store, demo: true });
  assert.match((await app.review()).workouts[0].why, /nope/);
  await app.autoUpdate();
  assert.equal(puts, 1);
  const app2 = createApp({ hevy, store, demo: true });
  error = new HevyError('offline', { uncertain: true });
  await app2.autoUpdate();
  error = null;
  assert.deepEqual(await app2.autoUpdate(), ['Sample Arm Day']);
});

test('saving some exercises keeps the workout listed until the rest are fixed', async () => {
  const { app } = setup();
  app.saveAuto(null);
  let [w] = (await app.review()).workouts;
  const ids = e => e.sets.map(s => s.bands.map(({ id, count }) => ({ id, count })));
  await app.saveWorkout({ workoutId: w.id, updatedAt: w.updatedAt, isPrivate: true, changes: { 0: ids(w.exercises[0]), 1: [[], []] }, notes: { 1: 'green\nyelow' } });
  [w] = (await app.review()).workouts;
  assert.deepEqual(w.exercises.map(e => [e.index, e.text]), [[1, 'green\nyelow']]);
  await app.saveWorkout({ workoutId: w.id, updatedAt: w.updatedAt, isPrivate: true, changes: { 1: [picks(green), picks(yellow)] } });
  assert.deepEqual((await app.review()).workouts, []);
});

test('the shared or private choice is remembered, for the workout and for the next one', async () => {
  const { app, hevy, store } = setup();
  app.saveAuto(null);
  let [w] = (await app.review()).workouts;
  assert.equal(w.isPrivate, null, 'nothing to go on yet');
  const save = (isPrivate, changes = {}) => app.saveWorkout({ workoutId: w.id, updatedAt: w.updatedAt, isPrivate, changes });
  await save(false, { 0: [picks(red), picks(red), picks(red)] });
  [w] = (await app.review()).workouts;
  assert.equal(w.isPrivate, false);

  // Automatic updates finish it without overriding that choice.
  store.set('auto', { visibility: 'private', since: 0 });
  const live = await hevy.workout('W1');
  live.exercises[0].pinned_notes = [{ content: 'red' }];
  live.exercises[1].pinned_notes = [{ content: 'green' }];
  await hevy.updateWorkout('W1', { exercises: live.exercises });
  assert.deepEqual(await app.autoUpdate(), ['Sample Arm Day']);
  assert.equal((await hevy.workout('W1')).is_private, false);

  const other = setup();
  other.store.set('last-private', true);
  other.app.saveAuto('public');
  assert.equal((await other.app.review()).workouts[0].isPrivate, true);
  const fresh = setup();
  fresh.app.saveAuto('private');
  assert.equal((await fresh.app.review()).workouts[0].isPrivate, true);
});

test('a flagged note can be rewritten in Stretch', async () => {
  const { app, hevy, store } = setup();
  store.set('auto', { visibility: 'private', since: 0 });
  const raw = await hevy.workout('W1');
  raw.exercises[1].pinned_notes = [{ content: 'Bands:\nGreen\nGreen' }, { content: 'set 1 green, set 2 blue' }];
  await hevy.updateWorkout('W1', { exercises: raw.exercises });
  const [w] = (await app.review()).workouts, [e] = w.exercises;
  assert.deepEqual([e.note, e.text], ['! set 1 green, set 2 blue', 'set 1 green, set 2 blue']);

  const types = e.sets.map(s => s.type);
  assert.match(app.readNote({ note: 'green\nbleu', types }).problem, /bleu/);
  assert.match(app.readNote({ note: 'nothing', types }).problem, /No bands/);
  const read = app.readNote({ note: '! green\n! blue, hard', types });
  assert.deepEqual([read.problem, read.sets.map(comboLabel)], [null, ['Green', 'Blue']]);

  await app.saveWorkout({ workoutId: w.id, updatedAt: w.updatedAt, isPrivate: true, changes: { 1: read.sets.map(s => s.map(({ id, count }) => ({ id, count }))) }, notes: { 1: '! green\n! blue, hard\n' } });
  const after = (await hevy.workout('W1')).exercises;
  assert.deepEqual(after[1].pinned_notes, [{ content: 'Bands:\nGreen\nGreen' }, { content: 'green\nblue, hard' }]);
  assert.deepEqual(after[1].sets.map(s => Math.round(s.weight_kg / LB)), [30, 40]);
  assert.equal(after[0].pinned_notes[0].content, 'red + yellow\nred + yellow\njust red');
  assert.deepEqual((await app.review()).workouts, []);
});

test('webhooks are only accepted with a valid signature', () => {
  const raw = '{"type":"workout.created","workoutId":"w","userId":"u"}';
  const sign = (body, key) => 'sha256=' + createHmac('sha256', key).update(body).digest('hex');
  assert.equal(readWebhook(raw, sign(raw, 'key'), 'key').userId, 'u');
  assert.equal(readWebhook(raw, sign(raw, 'other'), 'key'), null);
  assert.equal(readWebhook(raw + ' ', sign(raw, 'key'), 'key'), null);
  assert.equal(readWebhook(raw, undefined, 'key'), null);
  assert.equal(readWebhook('nope', sign('nope', 'key'), 'key'), null);
});

test('people who disconnect are deleted after the grace period, and nobody else', async t => {
  const { oauth } = await tokenServer(t, () => [400, { error: 'invalid_grant' }]);
  const root = openStore(':memory:', 'secret');
  const [gone, active, back, stale] = ['gone', 'active', 'back', 'stale'].map(id => userStore(id, root));
  for (const u of [gone, active, back]) u.saveTokens({ access: 'a', refresh: 'r', expires: 0 });
  await assert.rejects(oauthTransport({ oauth, store: gone, send: async () => {} })('GET', '/'));
  back.set('disconnected', null);
  root.createSession('stale'); // can't read the tokens, but still logged in
  assert.deepEqual(root.deleteDisconnected(1000), []);
  assert.deepEqual(root.deleteDisconnected(1000, Date.now() + 2000), ['gone']);
  assert.deepEqual(root.userIds().sort(), ['active', 'back', 'stale']);
  assert.deepEqual(root.deleteDisconnected(1000, Date.now() + 90 * 24 * 3600_000), ['stale']);
});

test('a finished workout updates again whenever its note is edited later, even back to what it was', async t => {
  const { app, hevy, store, calls } = setup();
  store.set('auto', { visibility: 'private', since: 0 });
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  const write = async content => {
    const w = await hevy.workout('W1');
    for (const e of w.exercises) e.pinned_notes = [{ content }];
    now += 24 * 3600_000; // a day later
    await new Promise(r => setTimeout(r, 2));
    await hevy.updateWorkout('W1', { exercises: w.exercises });
    await app.autoUpdate();
    return (await hevy.workout('W1')).exercises.map(e => Math.round(e.sets[0].weight_kg / LB));
  };
  assert.deepEqual(await write('red'), [20, 20]);
  assert.deepEqual(await write('blue'), [40, 40]);
  assert.deepEqual(await write('red'), [20, 20]);
  assert.deepEqual(await write('blue'), [40, 40]);
  const puts = count(calls, 'PUT /v1/workouts/W1');
  now += 24 * 3600_000;
  await app.autoUpdate();
  assert.equal(count(calls, 'PUT /v1/workouts/W1'), puts, 'nothing is sent when nothing changed');
});

test('a maybe is flagged, and ignoring it puts the note back', async () => {
  const { app, hevy, store, calls } = setup();
  store.set('auto', { visibility: 'public', since: 0 });
  const w = await hevy.workout('W1');
  for (const e of w.exercises) e.pinned_notes = [{ content: 'keep back straight. red' }];
  await hevy.updateWorkout('W1', { exercises: w.exercises });
  const [listed] = (await app.review()).workouts;
  assert.equal(listed.why, 'A note mentions a band');
  let now = await hevy.workout('W1');
  assert.deepEqual(now.exercises.map(e => e.pinned_notes[0].content), Array(2).fill('! keep back straight. red'));
  assert.ok(now.exercises.every(e => e.sets.every(s => s.weight_kg === 0)));

  await app.ignoreWorkout({ workoutId: listed.id, updatedAt: listed.updatedAt });
  now = await hevy.workout('W1');
  assert.deepEqual(now.exercises.map(e => e.pinned_notes[0].content), Array(2).fill('keep back straight. red'));
  assert.equal(now.is_private, false, 'keeps the visibility');
  const puts = count(calls, 'PUT /v1/workouts/W1');
  assert.deepEqual((await app.review()).workouts, []);
  assert.deepEqual(await app.autoUpdate(), []);
  assert.equal(count(calls, 'PUT /v1/workouts/W1'), puts);
  assert.equal(app.isFixing(), false);
});

test('remembered entries are capped, keeping the most recently used', () => {
  const map = new Map();
  for (const k of ['a', 'b', 'c']) remember(map, k, 1, 3);
  remember(map, 'a', 2, 3);
  remember(map, 'd', 1, 3);
  assert.deepEqual([...map], [['c', 1], ['a', 2], ['d', 1]]);
});

test('login attempts are limited per address, and start over after the window', () => {
  let time = 0;
  const allow = createLimit(2, 1000, { keys: 2, now: () => time });
  assert.deepEqual([allow('a'), allow('a'), allow('a'), allow('b')], [true, true, false, true]);
  time = 1000;
  assert.equal(allow('a'), true);
  allow('c'); // a third address pushes out the oldest
  assert.equal(allow('b'), true);
});

test('addresses are trusted only from Fly, and one IPv6 network counts once', () => {
  const req = (remoteAddress, fly) => ({ headers: fly ? { 'fly-client-ip': fly } : {}, socket: { remoteAddress } });
  assert.equal(clientAddress(req('10.0.0.1', '1.2.3.4'), true), '1.2.3.4');
  assert.equal(clientAddress(req('10.0.0.1', '1.2.3.4'), false), '10.0.0.1');
  assert.equal(clientAddress(req('::ffff:10.0.0.1'), false), '10.0.0.1');
  assert.equal(clientAddress(req('2001:db8:1:2:aaaa::1'), false), clientAddress(req('2001:0db8:1:2:bbbb:1:2:3'), false));
  assert.notEqual(clientAddress(req('2001:db8:1:2::1'), false), clientAddress(req('2001:db8:1:3::1'), false));
});

test('changing a band weight leaves past workouts alone, until their note is edited', async () => {
  for (const before of [0, 20 * LB]) { // updated by Stretch, or already right
    const { app, hevy, store } = setup();
    store.set('auto', { visibility: 'private', since: 0 });
    const edit = async (content, kg) => {
      const w = await hevy.workout('W1');
      for (const e of w.exercises) { e.pinned_notes = [{ content }]; if (kg != null) for (const x of e.sets) x.weight_kg = kg; }
      await new Promise(r => setTimeout(r, 2));
      await hevy.updateWorkout('W1', { exercises: w.exercises });
      await app.autoUpdate();
    };
    const lbs = async () => Math.round((await hevy.workout('W1')).exercises[0].sets[0].weight_kg / LB);
    await edit('red', before);
    assert.equal(await lbs(), 20);
    app.saveBands(app.state().bands.map(b => (b.name === 'Red' ? { ...b, weightKg: 25 * LB } : b)));
    await app.autoUpdate();
    assert.equal(await lbs(), 20);
    assert.deepEqual((await app.review()).workouts, []);
    await edit('red, felt easy');
    assert.equal(await lbs(), 25);
  }
});

test('one person asking too much is stopped without reaching Hevy', async () => {
  let asked = 0, left = 2;
  const request = limitTransport(async () => { asked++; return 'ok'; }, () => left-- > 0);
  assert.deepEqual([await request('GET', '/'), await request('GET', '/')], ['ok', 'ok']);
  await assert.rejects(request('GET', '/'), e => e.status === 429 && e.justThem && !e.uncertain);
  assert.equal(asked, 2);
});

test("Hevy's exercises are shared between users, custom ones are not", async () => {
  const list = () => new Hevy(async () => ({ page_count: 1, exercise_templates: [
    { id: '1', title: 'Row', type: 'weight_reps', equipment: 'resistance_band', is_custom: false, thumbnail_url: 'x' },
    { id: '2', title: 'Mine', type: 'weight_reps', equipment: 'other', is_custom: true }] })).templates();
  const [a, b] = [await list(), await list()];
  assert.equal(a[0], b[0]);
  assert.notEqual(a[1], b[1]);
  assert.deepEqual(a[0], { id: '1', title: 'Row', type: 'weight_reps', equipment: 'resistance_band', is_custom: false });
});

test('nothing but the workout list is fetched when every workout is settled', async () => {
  const { app, store, calls } = setup();
  store.set('auto', { visibility: 'private', since: 0 });
  store.set('handled', { W0: { updatedAt: '2026-01-05T17:40:00Z' }, W1: { updatedAt: '2026-01-07T17:30:00Z' } });
  await app.autoUpdate();
  assert.deepEqual(calls, ['GET /v1/workouts']);
});

test('routines are kept for a minute, but reloading, saving and errors get new ones', async t => {
  const { app, calls, hevy } = setup();
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  const asked = () => count(calls, 'GET /v1/routines');
  await Promise.all([app.routines(true), app.next(true)]);
  await app.routines();
  assert.equal(asked(), 1, 'opening the home page asks once, and going back not at all');
  now += 5000;
  await app.routines(true);
  assert.equal(asked(), 2, 'reloading the page');
  now += 61_000;
  const [r] = (await app.routines()).routines;
  assert.equal(asked(), 3, 'after a minute');
  await app.saveRoutine({ routineId: r.id, updatedAt: r.updatedAt, changes: { 1: [picks(red), picks(red)] } });
  assert.equal(comboLabel((await app.routines()).routines[0].exercises[1].sets[0].bands), 'Red');
  assert.equal(asked(), 4, 'after saving');

  now += 61_000;
  const real = hevy.routines;
  hevy.routines = async () => { throw new HevyError('down'); };
  await assert.rejects(app.routines(), /down/);
  hevy.routines = real;
  assert.equal((await app.routines()).routines.length, 1, 'an error is not kept');
});

test('a warning is logged when Hevy saves other notes than it was sent', async t => {
  const logged = t.mock.method(console, 'error', () => {});
  for (const lose of [false, true]) {
    const inner = demoTransport(), store = userStore();
    store.set('bands', demoData().bands); store.set('auto', { visibility: 'private', since: 0 });
    const hevy = new Hevy(async (m, p, b) => {
      const r = await inner(m, p, b);
      if (lose && m === 'PUT') r.exercises[0].pinned_notes[0].content = 'red +';
      return r;
    });
    await createApp({ hevy, store, demo: true }).autoUpdate();
    assert.equal(logged.mock.calls.filter(c => /different notes/.test(c.arguments[0])).length, lose ? 1 : 0);
  }
  assert.ok(logged.mock.calls.every(c => !/red/.test(c.arguments[0])), 'without the note itself');
});

test('only people who turned it on are checked', () => {
  const store = openStore(':memory:', 'secret');
  const a = userStore('a', store), b = userStore('b', store);
  userStore('c', store);
  a.set('auto', { visibility: 'public', since: 1 }); b.set('auto', null);
  assert.deepEqual(store.autoUsers(), ['a']);
});

test('notes are only read on resistance band exercises', async () => {
  const inner = demoTransport();
  const hevy = new Hevy(async (m, p, b) => {
    const r = await inner(m, p, b);
    if (p.startsWith('/v1/exercise_templates')) r.exercise_templates.find(t => t.id === 'D2').equipment = 'barbell';
    return r;
  });
  const store = userStore();
  store.set('bands', demoData().bands);
  const { workouts } = await createApp({ hevy, store, demo: true }).review();
  assert.deepEqual(workouts.flatMap(w => w.exercises.map(e => e.title)), ['Sample Band Row']);
});

test('a band exercise created a moment ago is recognized', async () => {
  const inner = demoTransport();
  let hidden = true, loads = 0;
  const hevy = new Hevy(async (m, p, b) => {
    const r = await inner(m, p, b);
    if (p.startsWith('/v1/exercise_templates')) { loads++; if (hidden) r.exercise_templates = r.exercise_templates.filter(t => t.id !== 'D2'); }
    return r;
  });
  const store = userStore();
  store.set('bands', demoData().bands);
  const app = createApp({ hevy, store, demo: true });
  await app.routines();
  hidden = false;
  assert.equal((await app.review()).workouts[0].exercises[0].title, 'Sample Band Curl');
  assert.equal(loads, 2);
  await app.review();
  assert.equal(loads, 2);
});

test('an ignored workout stays ignored', async () => {
  const { app } = setup();
  const [w] = (await app.review()).workouts;
  await app.ignoreWorkout({ workoutId: w.id, updatedAt: w.updatedAt });
  assert.deepEqual((await app.review()).workouts, []);
});

test('workout updates keep effort ratings and drop routine-only fields', () => {
  const out = toHevyWorkoutExercise({ exercise_template_id: 'D1', superset_id: 1, pinned_notes: [{ content: 'red' }], sets: [{ type: 'normal', weight_kg: 1, reps: 5, rpe: 8.5 }] }, 'weight_reps', [[use(red)]]);
  assert.deepEqual(Object.keys(out).sort(), ['exercise_template_id', 'pinned_notes', 'sets', 'superset_id']);
  assert.deepEqual([out.sets[0].rpe, 'rep_range' in out.sets[0], out.sets[0].weight_kg], [8.5, false, comboKg([use(red)])]);
});

test('free accounts see how many custom exercises still fit', async () => {
  const { app } = setup();
  assert.equal((await app.exercises()).room, 7);
  await app.addExercises(starters.slice(0, 5).map(s => s.key));
  assert.equal((await app.exercises()).room, 2);
});

test('an exercise Hevy accepts but never lists is not called added', async () => {
  const inner = demoTransport();
  const hevy = new Hevy(async (m, p, b) => (m === 'POST' ? { id: 'ghost' } : inner(m, p, b)));
  const r = await createApp({ hevy, store: userStore(), demo: true }).addExercises(['band-bicep-curl']);
  assert.deepEqual(r.added, []);
  assert.match(r.error, /doesn't list it yet/);
});

test('the same exercise is recognized under a different name', () => {
  assert.equal(norm('Band Lateral Raise'), norm('Lateral Raise (Band)'));
  assert.equal(norm('Band Pull Apart'), norm('Pullaparts (Band)'));
  assert.equal(norm('Band Chest Press'), norm('Chest Press (Band)'));
  assert.notEqual(norm('Band Chest Press'), norm('Band Leg Press'));
  assert.equal(new Set(starters.map(s => norm(s.title))).size, starters.length);
});

test('starter exercises use values Hevy accepts', () => {
  const muscles = 'abdominals shoulders biceps triceps forearms quadriceps hamstrings calves glutes abductors adductors lats upper_back traps lower_back chest cardio neck full_body other'.split(' ');
  const types = 'weight_reps reps_only bodyweight_reps bodyweight_assisted_reps duration weight_duration'.split(' ');
  assert.equal(new Set(starters.map(s => s.key)).size, starters.length);
  for (const s of starters) {
    assert.ok([s.muscle, ...s.others].every(m => muscles.includes(m)), s.title);
    assert.ok(types.includes(s.type), s.title);
  }
});

test('users cannot see each other, and deleting one removes their data', () => {
  const store = openStore(':memory:', 'secret');
  const a = userStore('a', store), b = userStore('b', store);
  a.set('bands', [1]); a.saveTokens({ access: 'x' });
  assert.equal(b.get('bands', null), null);
  const { token } = store.createSession('a');
  assert.equal(store.sessionUser(token), 'a');
  store.deleteUser('a');
  assert.equal(store.sessionUser(token), null);
  assert.equal(a.get('bands', null), null);
  assert.equal(a.tokens(), null);
});

test('tokens are encrypted on disk and unreadable with a different secret', t => {
  const dir = mkdtempSync(join(tmpdir(), 'Stretch-'));
  t.after(() => rmSync(dir, { recursive: true }));
  const file = join(dir, 'x.db');
  userStore('u', openStore(file, 'one')).saveTokens({ access: 'plain-token' });
  assert.deepEqual(openStore(file, 'one').forUser('u').tokens(), { access: 'plain-token' });
  assert.equal(openStore(file, 'two').forUser('u').tokens(), null);
  for (const f of readdirSync(dir)) assert.ok(!readFileSync(join(dir, f)).includes('plain-token'));
});

async function tokenServer(t, reply) {
  const seen = [];
  const server = createServer(async (req, res) => {
    let body = ''; for await (const c of req) body += c;
    const params = Object.fromEntries(new URLSearchParams(body));
    seen.push(params);
    const [status, data] = reply(params);
    res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(data));
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  return { seen, oauth: createOAuth({ clientId: 'id', clientSecret: 'sec', redirectUri: 'http://localhost:3000/oauth/callback', tokenUrl: `http://127.0.0.1:${server.address().port}` }) };
}

test('simultaneous requests share one refresh, and the new refresh token is kept', async t => {
  const { seen, oauth } = await tokenServer(t, () => [200, { access_token: 'new', refresh_token: 'r2', expires_in: 3600 }]);
  const store = userStore();
  store.saveTokens({ access: 'old', refresh: 'r1', expires: 0 });
  const used = [];
  const request = oauthTransport({ oauth, store, send: async access => { used.push(access); return 'ok'; } });
  await Promise.all([request('GET', '/a'), request('GET', '/b'), request('GET', '/c')]);
  assert.equal(seen.length, 1);
  assert.deepEqual(seen[0], { grant_type: 'refresh_token', refresh_token: 'r1', client_id: 'id', client_secret: 'sec' });
  assert.deepEqual(used, ['new', 'new', 'new']);
  assert.equal(store.tokens().refresh, 'r2');
});

test('a revoked connection asks for login and forgets the tokens', async t => {
  const { oauth } = await tokenServer(t, () => [400, { error: 'invalid_grant' }]);
  const store = userStore();
  store.saveTokens({ access: 'a', refresh: 'r', expires: Date.now() + 3600_000 });
  const request = oauthTransport({ oauth, store, send: async () => { throw new HevyError('no', { status: 401 }); } });
  await assert.rejects(request('GET', '/a'), e => e.status === 401);
  assert.equal(store.tokens(), null);
});

test('a Hevy outage during refresh keeps the tokens', async t => {
  const { oauth } = await tokenServer(t, () => [503, {}]);
  const store = userStore();
  store.saveTokens({ access: 'a', refresh: 'r', expires: 0 });
  await assert.rejects(oauthTransport({ oauth, store, send: async () => {} })('GET', '/a'), /unavailable/);
  assert.equal(store.tokens().refresh, 'r');
});
