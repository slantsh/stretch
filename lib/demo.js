// An in-memory stand-in for Hevy, so Stretch can be tried without an account.
import { randomUUID } from 'node:crypto';
import { LB } from './bands.js';
import { HevyError } from './hevy.js';

const band = (id, name, color, lb) => ({ id, name, color, weightKg: lb * LB, qty: 1 });
const BANDS = [band('y', 'Yellow', '#f2c230', 10), band('r', 'Red', '#e5484d', 20), band('g', 'Green', '#3aa675', 30), band('b', 'Blue', '#3b82f6', 40), band('k', 'Black', '#2b2b2b', 50)];

/** Bands and a plan for the sample routine, so there's something to see straight away. */
export function demoData() {
  const combo = BANDS.slice(0, 2).map(({ qty, ...b }) => ({ ...b, count: 1 }));
  return { bands: BANDS, plans: { R1: { exercises: [{ templateId: 'D1', at: 0, sets: [combo, combo, combo] }, { templateId: 'D2', at: 0, sets: [[], []] }] } } };
}

export function demoTransport() {
  const t = (id, title, type, muscle) => ({ id, title, type, primary_muscle_group: muscle, secondary_muscle_groups: [], equipment: 'resistance_band', is_custom: false, thumbnail_url: null });
  const templates = [t('D1', 'Sample Band Row', 'weight_reps', 'upper_back'), t('D2', 'Sample Band Curl', 'weight_reps', 'biceps')];
  const set = (index, lb, reps, rep_range = null) => ({ index, type: 'normal', weight_kg: lb * LB, reps, rep_range });
  const range = { start: 8, end: 12 };
  const ex = (index, tpl, sets) => ({ index, title: tpl.title, exercise_template_id: tpl.id, superset_id: null, rest_seconds: 90, pinned_notes: [], sets });
  const routines = [{
    id: 'R1', title: 'Sample Pull Day', folder_id: null, updated_at: '2026-01-01T00:00:00Z', created_at: '2026-01-01T00:00:00Z',
    exercises: [
      ex(0, templates[0], [0, 1, 2].map(i => set(i, 30, null, range))),
      ex(1, templates[1], [0, 1].map(i => set(i, 10, 15))),
    ],
  }];
  const workouts = [{
    id: 'W0', routine_id: 'R1', title: 'Sample Pull Day', start_time: '2026-01-05T17:00:00Z', end_time: '2026-01-05T17:40:00Z', updated_at: '2026-01-05T17:40:00Z',
    exercises: [ex(0, templates[0], [set(0, 30, 12), set(1, 30, 12), set(2, 30, 12)])],
  }];
  workouts.unshift({
    id: 'W1', routine_id: null, title: 'Sample Arm Day', start_time: '2026-01-07T17:00:00Z', end_time: '2026-01-07T17:30:00Z', updated_at: '2026-01-07T17:30:00Z', media: [],
    exercises: [
      { ...ex(0, templates[1], [set(0, 0, 12), set(1, 0, 10), set(2, 0, 9)]), pinned_notes: [{ id: 'N1', content: 'red + yellow\nred + yellow\njust red' }] },
      { ...ex(1, templates[0], [set(0, 0, 15), set(1, 0, 15)]), pinned_notes: [{ id: 'N2', content: 'set 1 green, set 2 blue' }] },
    ],
  });
  const page = (key, items) => ({ page: 1, page_count: 1, [key]: structuredClone(items) });

  return async (method, path, body) => {
    const p = path.split('?')[0], routine = routines.find(r => p === `/v1/routines/${r.id}`), workout = workouts.find(w => p === `/v1/workouts/${w.id}`);
    if (method === 'GET') {
      if (p === '/v1/user/info') return { data: { weight_unit: 'lbs', is_pro: false } };
      if (p === '/v1/exercise_templates') return page('exercise_templates', templates);
      if (p === '/v1/routines') return page('routines', routines);
      if (p === '/v1/workouts') return page('workouts', workouts);
      if (workout) return structuredClone(workout);
      if (p.startsWith('/v1/routines/')) return { routine: structuredClone(routine) };
    }
    if (method === 'POST' && p === '/v1/exercise_templates') {
      const x = body.exercise, id = randomUUID();
      templates.push({ ...t(id, x.title, x.exercise_type, x.muscle_group), is_custom: true });
      return { id };
    }
    if (method === 'PUT' && workout) {
      const { exercises, ...rest } = structuredClone(body.workout);
      workout.exercises = exercises.map((e, index) => ({ ...workout.exercises[index], ...e, index }));
      Object.assign(workout, rest, { updated_at: new Date().toISOString() });
      return structuredClone(workout);
    }
    if (method === 'PUT' && routine) {
      // The real API does this, although its docs call rep_range nullable.
      if (body.routine.exercises.some(e => e.sets.some(s => s.rep_range === null))) throw new HevyError('Hevy returned an error (400): Expected object, received null');
      Object.assign(routine, structuredClone(body.routine), { updated_at: new Date().toISOString() });
      routine.exercises = routine.exercises.map((e, index) => ({ ...e, index, title: templates.find(x => x.id === e.exercise_template_id)?.title }));
      return { routine: structuredClone(routine) };
    }
    throw new Error(`Demo has no ${method} ${p}`);
  };
}
