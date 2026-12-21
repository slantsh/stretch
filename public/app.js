import { compile } from '/formula.js';

const LB = 0.45359237;
const $ = id => document.getElementById(id);
const view = $('view'), sheet = $('sheet');

/** Tiny element builder: h('button', { class: 'x', onclick }, 'Text', child) */
function h(tag, props = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v == null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'style') for (const [p, x] of Object.entries(v)) el.style.setProperty(p, x);
    else if (k === 'value') el.value = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  el.append(...kids.flat().filter(k => k != null && k !== false));
  return el;
}
const show = (...kids) => { view.replaceChildren(...kids.flat().filter(k => k != null && k !== false)); scrollTo(0, 0); };

/** Drawn instead of typed, so arrows are the same size and weight on every device. */
function icon(path, size = 22) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg'), p = document.createElementNS(svg.namespaceURI, 'path');
  for (const [k, v] of Object.entries({ viewBox: '0 0 24 24', width: size, height: size, fill: 'none', stroke: 'currentColor', 'stroke-width': 2.5, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' })) svg.setAttribute(k, v);
  p.setAttribute('d', path);
  svg.append(p);
  return svg;
}
const chevron = () => icon('M9 5l7 7-7 7', 18);
const backButton = onclick => h('button', { class: 'back', 'aria-label': 'Back', onclick }, icon('M20 12H4M11 5l-7 7 7 7'));
/** Grey boxes the size of what's loading, so the page doesn't jump when it arrives. */
const skeleton = count => h('div', { class: 'list', role: 'status', 'aria-label': 'Loading' }, Array.from({ length: count }, () => h('div', { class: 'skeleton' })));

let state = null;

class ApiError extends Error { constructor(m, status) { super(m); this.status = status; } }
async function api(method, path, body) {
  let res;
  try {
    res = await fetch(path, { method, headers: body && { 'content-type': 'application/json' }, body: body && JSON.stringify(body) });
  } catch { throw new ApiError("Couldn't reach Stretch. Check your connection.", 0); }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(data.error ?? `Error ${res.status}`, res.status);
  return data;
}

let toastTimer;
function toast(msg) {
  const t = $('toast');
  t.textContent = msg; t.hidden = false;
  // A modal dialog covers the page, so show the message inside it while one is open.
  (sheet.open ? sheet : document.body).append(t);
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, 5000);
}
/** Run an action, showing any error. A 401 means the Hevy login is gone. Returns true if it worked. */
async function run(fn, button) {
  if (button) button.disabled = true;
  try { await fn(); return true; } catch (e) {
    if (e.status === 401) { closeSheet(); renderLogin(e.message); } else { if (!e.status) console.error(e); toast(e.message); }
    return false;
  } finally { if (button) button.disabled = false; }
}

// ---- weights ----
const toUnit = kg => (state.unit === 'lb' ? kg / LB : kg);
const toKg = n => (state.unit === 'lb' ? n * LB : n);
const num = n => String(Math.round(n * 100) / 100);
const fmt = kg => `${num(Math.round(toUnit(kg) * 10) / 10)} ${state.unit}`;
const parse = s => { const n = Number(String(s).trim().replace(',', '.')); return String(s).trim() && Number.isFinite(n) && n >= 0 ? n : null; };
const comboKg = bands => bands.reduce((s, b) => s + b.weightKg * b.count, 0);
const comboLabel = bands => bands.map(b => (b.count > 1 ? `${b.count}× ${b.name}` : b.name)).join(' + ');
const copy = bands => bands.map(b => ({ ...b }));
const stripes = bands => h('span', { class: 'stripes' }, bands.flatMap(b => Array.from({ length: b.count }, () => h('i', { style: { background: b.color } }))));

// ---- sheet ----
function openSheet(...kids) { sheet.replaceChildren(...kids.filter(Boolean)); if (!sheet.open) sheet.showModal(); }
function closeSheet() { document.body.append($('toast')); if (sheet.open) sheet.close(); }
sheet.addEventListener('click', e => { if (e.target === sheet) closeSheet(); });
function confirmSheet(title, text, yes, action) {
  openSheet(h('h3', {}, title), text && h('p', { class: 'dim' }, text), h('div', { class: 'row', style: { 'margin-top': '16px' } },
    h('button', { class: 'grow', onclick: closeSheet }, 'Cancel'),
    h('button', { class: 'grow danger', onclick: () => { closeSheet(); action(); } }, yes)));
}

const footer = extra => h('footer', {}, h('span', { class: 'links' }, h('a', { href: '/privacy' }, 'Privacy policy'),
  h('a', { href: 'https://github.com/slantsh/stretch', target: '_blank', rel: 'noopener' }, 'GitHub')), extra);
const logOut = () => run(async () => { await api('POST', '/api/logout', {}); boot(); });
const deleteData = () => confirmSheet('Delete your Stretch data?', 'This deletes your bands, combos and Hevy login. Your routines stay in Hevy. To fully disconnect, also remove Stretch in Hevy under “Apps and AI plugins”.', 'Delete', () => run(async () => {
  await api('POST', '/api/delete-data', {}); renderLogin('Your Stretch data was deleted.');
}));
/** The username, which opens a menu with Log out and Delete my data. */
function accountMenu() {
  if (state.demo) return null;
  const menu = h('div', { class: 'menu', id: 'account-menu', hidden: true },
    h('button', { onclick: logOut }, 'Log out'), h('button', { class: 'danger', onclick: () => { toggle(false); deleteData(); } }, 'Delete my data'));
  const name = h('button', { class: 'user', 'aria-expanded': 'false', 'aria-controls': 'account-menu', 'aria-label': `Account: ${state.username}`, onclick: () => toggle(menu.hidden) },
    h('span', {}, state.username), icon('M6 15l6-6 6 6', 16));
  const box = h('div', { class: 'account' }, menu, name);
  const outside = e => { if (!box.contains(e.target)) toggle(false); };
  const escape = e => { if (e.key === 'Escape') { toggle(false); name.focus(); } };
  function toggle(open) {
    menu.hidden = !open;
    name.setAttribute('aria-expanded', String(open));
    for (const [event, close] of [['pointerdown', outside], ['keydown', escape]]) document[open ? 'addEventListener' : 'removeEventListener'](event, close);
  }
  return box;
}

// ---- login ----
function renderLogin(message) {
  state = { unit: 'lb', bands: sampleBands() }; // for the example
  const demo = createDemo({ loop: true });
  show(h('div', { class: 'login split' }, h('div', {},
      h('img', { src: '/icon.svg', alt: '' }), h('h1', {}, 'Write your bands in Hevy notes. Get the real weight.'),
      message && h('p', { role: 'alert' }, message),
      h('p', {}, 'For any exercise set to Resistance Band in Hevy. Free, in kg or lb, and you don\'t need Hevy Pro.'),
      h('p', { style: { margin: '24px 0 16px' } }, h('a', { class: 'btn primary wide', href: '/login' }, 'Log in with Hevy')),
      h('p', { class: 'small' }, 'Stretch reads your routines, recent workouts, exercises and weight unit. It updates the weights of new workouts from your band notes a few seconds after you finish them, which you can turn off. It changes routines and adds exercises only when you tell it to. Your bands and Hevy login are stored here until you delete them.'),
      h('p', { class: 'small' }, 'Stretch for Hevy is independent. It is not made or endorsed by Hevy.')),
    demo.view), footer());
  demo.play(0, true);
}

// ---- how it works ----
/** Example notes made from the person's own bands. Each set's result is a list of bands, or null when it isn't updated. */
function examples() {
  const one = b => ({ ...b, count: 1 });
  const [a, b] = state.bands.map(one), low = x => x.name.toLowerCase();
  // Two letters swapped, which Stretch recognizes for any band name. Any color it doesn't know works too.
  const name = state.bands.map(low).find(n => /^[a-z]{4,}$/.test(n) && n[1] !== n[2]);
  const typo = name ? name[0] + name[2] + name[1] + name.slice(3) : ['teal', 'violet'].find(c => !state.bands.some(x => low(x).includes(c)));
  const flagged = `! ${typo}`, right = name ?? low(a);
  return [
    { title: 'One line covers every set', lines: [low(a)], sets: [[a], [a], [a]] },
    { title: 'Or write a line for each set', lines: b ? [`${low(a)} + ${low(b)}`, low(a), low(b)] : [low(a), low(a), '-'], sets: b ? [[a, b], [a], [b]] : [[a], [a], null] },
    { title: 'Comments go after a comma', lines: [`${low(a)}, felt easy`], sets: [[a], [a], [a]] },
    { title: 'Typos get a ! to fix', lines: [typo], flagged: [flagged], sets: [null, null, null] },
    { title: 'Fix the note, then save the workout', before: flagged, lines: [right], sets: Array(3).fill([one(state.bands.find(x => low(x) === right))]), saved: true },
  ];
}

/** The animated example. `play(0, true)` runs through every scene, once or over and over. */
function createDemo({ loop = false } = {}) {
  const scenes = examples(), still = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const title = h('h2', { 'aria-live': 'polite' }), note = h('div', { class: 'typed' }), step = h('p', { class: 'step' }), sets = h('div');
  const stage = h('div', { class: 'card', role: 'img' }, h('p', { class: 'where' }, 'Note on a resistance band exercise in Hevy'), note, step, sets);
  const PACE = 1.3; // higher is slower
  const pause = ms => new Promise(done => setTimeout(done, still ? 0 : ms * PACE));
  let playing = 0, current = 0, running = false;
  const control = h('button', { class: 'control', hidden: still, onclick: () => {
    if (running) { playing++; setRunning(false); } else play(current === scenes.length - 1 ? 0 : current, true);
  } });
  function setRunning(on) {
    running = on;
    control.replaceChildren(icon(on ? 'M9 6v12M15 6v12' : 'M8 5l11 7-11 7z', 20));
    control.setAttribute('aria-label', on ? 'Pause the example' : 'Play the example');
    control.title = on ? 'Pause' : 'Play';
  }

  async function play(index, goOn) {
    current = index;
    setRunning(goOn && !still);
    const turn = ++playing, stopped = () => turn !== playing || !stage.isConnected;
    const scene = scenes[index];
    tabs.forEach((t, i) => t.setAttribute('aria-pressed', String(i === index)));
    title.textContent = scene.title;
    stage.setAttribute('aria-label', `Note: ${(scene.flagged ?? scene.lines).join(', then ')}. ${scene.saved ? 'After the workout is saved' : 'After the workout is finished'}: ${scene.sets.map((s, i) => `Set ${i + 1}: ${s ? `${comboLabel(s)}, ${fmt(comboKg(s))}` : 'not updated'}`).join('. ')}.`);
    const cells = scene.sets.map(() => h('div', { class: 'weight' }, '–')), sources = cells.map(() => h('span', { class: 'source' }));
    sets.replaceChildren(...cells.map((c, i) => h('div', { class: 'set example' }, h('span', {}, `Set ${i + 1}`), c, sources[i])));
    step.className = 'step';
    step.textContent = scene.saved ? 'Editing the workout in Hevy' : 'Logging the workout in Hevy';
    note.textContent = scene.before ?? '';
    note.classList.toggle('flagged', !!scene.before);
    if (scene.before) await pause(1300);
    if (stopped()) return;
    note.textContent = '';
    note.classList.remove('flagged');
    note.classList.add('typing');
    await pause(400);
    for (const ch of scene.lines.join('\n')) {
      if (stopped()) return;
      note.textContent += ch;
      await pause(ch === '\n' ? 260 : 65);
    }
    await pause(900);
    if (stopped()) return;
    note.classList.remove('typing');
    step.textContent = scene.saved ? 'Workout saved' : 'Workout finished';
    step.classList.add('done');
    await pause(700);
    if (stopped()) return;
    if (scene.flagged) { note.textContent = scene.flagged.join('\n'); note.classList.add('flagged'); }
    for (const [i, s] of scene.sets.entries()) {
      if (stopped()) return;
      if (s) { cells[i].textContent = fmt(comboKg(s)); sources[i].textContent = `Weight of ${comboLabel(s).toLowerCase()}`; }
      await pause(220);
    }
    if (!goOn || still) return;
    const last = index === scenes.length - 1;
    if (last && !loop) return setRunning(false);
    await pause(last ? 3200 : 2200);
    if (!stopped()) play(last ? 0 : index + 1, true);
  }

  const tabs = scenes.map((s, i) => h('button', { class: 'tab grow', 'aria-label': s.title, title: s.title, onclick: () => play(i, false) }));
  return { view: h('div', { class: 'demo' }, title, stage, h('div', { class: 'row' }, tabs, control)), play, stop: () => { playing++; } };
}

function renderGuide() {
  const demo = createDemo();
  show(h('div', { class: 'split' },
    h('div', {}, h('h1', {}, 'Write your bands in the note'),
      h('p', {}, 'Do this in Hevy each time you log a resistance band exercise. Your last note shows in grey to remind you.'),
      h('p', {}, 'Weights change after you ', h('strong', {}, 'finish'), ' the workout, or edit it later and ', h('strong', {}, 'save'), '.')),
    demo.view,
    h('p', {}, h('button', { class: 'primary wide', onclick: () => { demo.stop(); renderHome(); } }, 'Got it'))));
  demo.play(0, true);
}

// ---- home ----
let seenRoutines = 3; // how many placeholders to show next time

/** `fresh` skips the minute-old copy of the routines, for when the page was just opened. */
function renderHome(fresh) {
  const query = fresh === true ? '?fresh' : '';
  const section = (title, count, load) => {
    const body = h('div', {}, skeleton(count));
    const fill = () => run(async () => {
      try { body.replaceChildren(...await load()); } catch (e) {
        body.replaceChildren(h('button', { onclick: () => { body.replaceChildren(skeleton(count)); fill(); } }, 'Try again'));
        throw e;
      }
    });
    fill();
    return h('section', {}, h('h2', {}, title), body);
  };
  const updates = section('Workouts to update', 1, async () => {
    const { workouts } = await api('GET', '/api/review');
    state.lastAuto = (await api('GET', '/api/state')).lastAuto;
    const last = state.lastAuto && `${state.lastAuto.title}, ${day(state.lastAuto.start)} was updated from your notes.`;
    if (!workouts.length) return [h('p', { class: 'empty' }, last ? `Nothing to update. ${last}` : 'Nothing to update.')];
    return [h('div', { class: 'list' }, workouts.map(w =>
      h('button', { class: 'item', onclick: () => renderWorkout(w) }, h('span', { class: 'grow' }, h('strong', {}, w.title), w.why && h('br'), w.why), day(w.start), chevron())))];
  });
  const routines = section('Routines', seenRoutines, async () => {
    const list = (await api('GET', `/api/routines${query}`)).routines;
    seenRoutines = Math.min(8, Math.max(1, list.length));
    if (!list.length) return [h('p', { class: 'empty' }, 'No routines yet. Create one in Hevy to add bands to it.')];
    return [h('div', { class: 'list' }, list.map(r => h('button', { class: 'item', onclick: () => renderRoutine(r) }, h('strong', { class: 'grow' }, r.title), chevron())))];
  });
  updates.classList.add('updates');
  // Only there when there's something to suggest, so it goes where it can't push the rest around.
  const next = h('section', { class: 'next' });
  run(async () => {
    const found = (await api('GET', `/api/next${query}`)).next;
    if (found.length) next.replaceChildren(h('h2', {}, 'Ready to move up'), ...found.map(moveCard));
  });
  show(
    h('div', { class: 'row top' }, h('h1', {}, 'Stretch'),
      h('button', { class: 'help', 'aria-label': 'How to write notes', title: 'How to write notes', onclick: renderGuide }, h('span', { class: 'phone' }, '?'), h('span', { class: 'computer' }, 'How to write notes')),
      h('button', { class: 'push', onclick: renderExercises }, 'Exercises'), h('button', { onclick: renderBands }, 'Bands')),
    state.demo && h('p', { class: 'small dim' }, 'Demo with sample data. Nothing is sent to Hevy.'),
    h('div', { class: 'home' }, updates, routines, next),
    footer(accountMenu()));
}

function moveCard(m) {
  const side = bands => h('div', {}, h('b', {}, fmt(comboKg(bands))), comboLabel(bands), stripes(bands));
  return h('section', { class: 'card' },
    h('h3', {}, m.exercise),
    h('p', { class: 'dim' }, `${m.routine}, last time: ${m.results.join(', ')}`),
    h('div', { class: 'move' }, side(m.from), h('span', { 'aria-label': 'to' }, '→'), side(m.to)),
    h('button', { class: 'primary wide', onclick: async e => {
      const ok = await run(() => api('PUT', '/api/routines', { routineId: m.routineId, updatedAt: m.updatedAt, changes: { [m.index]: m.sets } }), e.currentTarget);
      if (ok) { renderHome(); toast(state.demo ? 'Updated in the demo' : 'Routine updated in Hevy'); }
    } }, `Use ${comboLabel(m.to)}`));
}

// ---- workout from notes ----
const day = iso => new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });

function renderWorkout(w) {
  let { isPrivate } = w;
  const ready = () => { save.disabled = isPrivate === null || !w.exercises.some(ex => ex.sets.some(s => s.bands.length)); };
  const save = h('button', { class: 'primary wide', disabled: true, onclick: async () => {
    const changes = Object.fromEntries(w.exercises.map(ex => [ex.index, ex.sets.map(s => s.bands.map(({ id, count }) => ({ id, count })))]));
    if (await run(() => api('PUT', '/api/workouts', { workoutId: w.id, updatedAt: w.updatedAt, isPrivate, changes, notes: rewritten }), save)) {
      renderHome(); toast(state.demo ? 'Updated in the demo' : 'Workout updated in Hevy');
    }
  } }, 'Update in Hevy');
  const who = [['Shared', false], ['Private', true]].map(([label, value]) => h('button', { class: 'grow', 'aria-pressed': String(isPrivate === value), onclick: e => {
    isPrivate = value;
    who.forEach(b => b.setAttribute('aria-pressed', String(b === e.currentTarget)));
    ready();
  } }, label));

  const rewritten = {};
  const card = ex => {
    const problem = h('p', { role: 'status' }), sets = h('div');
    const draw = () => {
      problem.textContent = ex.problem ?? ''; problem.hidden = !ex.problem;
      sets.replaceChildren(...ex.sets.map((s, i) => setRow(ex, s, i, s.bands.length ? `${fmt(s.weightKg ?? 0)} → ${fmt(comboKg(s.bands))}` : fmt(s.weightKg ?? 0), draw)));
      ready();
    };
    let note = h('p', { class: 'note' }, ex.note);
    if (ex.problem) {
      let latest = 0, wait;
      note = h('textarea', { 'aria-label': `Note for ${ex.title}`, maxlength: 10000, rows: Math.max(2, ex.text.split('\n').length), oninput: () => {
        rewritten[ex.index] = note.value;
        clearTimeout(wait);
        const mine = ++latest; // replies can arrive out of order
        save.disabled = true;
        wait = setTimeout(() => run(async () => {
          const read = await api('POST', '/api/note', { note: note.value, types: ex.sets.map(s => s.type) });
          if (mine !== latest) return;
          ex.problem = read.problem;
          ex.sets.forEach((s, i) => { s.bands = read.sets[i]; });
          draw();
        }), 300);
      } });
      note.value = ex.text;
    }
    const el = h('section', { class: 'card', 'aria-label': ex.title }, h('h3', {}, ex.title), note, problem, sets);
    draw();
    return el;
  };
  show(h('div', { class: 'row' }, backButton(renderHome), h('h1', { class: 'grow' }, w.title),
      h('button', { onclick: async e => { if (await run(() => api('POST', '/api/workouts/ignore', { workoutId: w.id, updatedAt: w.updatedAt }), e.currentTarget)) renderHome(); } }, 'Ignore')),
    h('div', { class: 'cards' }, w.exercises.map(card)),
    h('h2', {}, 'Who can see this workout?'),
    h('p', {}, "Hevy doesn't tell Stretch, and updating sets it again. Shared can show as Followers in Hevy."),
    h('div', { class: 'row narrow' }, who),
    h('p', { class: 'narrow' }, save));
}

// ---- routine ----
/** One set with a button to change its bands. */
function setRow(ex, s, i, text, changed) {
  return h('div', { class: 'set' }, h('span', { class: 'dim' }, s.type === 'warmup' ? 'W' : String(i + 1)), h('span', {}, target(s)),
    h('button', { class: 'weight', 'aria-label': `Bands for set ${i + 1} of ${ex.title}: ${s.bands.length ? comboLabel(s.bands) : 'none'}, ${text}`, onclick: () => pickBands(s.bands, ex.sets.length > 1, (bands, all) => {
      for (const t of all ? ex.sets : [s]) t.bands = copy(bands);
      changed();
    }) }, text, s.bands.length > 0 && stripes(s.bands)));
}
const target = s => (s.repRange?.start && s.repRange?.end ? `${s.repRange.start}-${s.repRange.end} reps` : s.reps ? `${s.reps} reps` : s.seconds ? `${s.seconds} s` : '');

function renderRoutine(r) {
  const changed = new Set();
  const leave = () => (changed.size ? confirmSheet('Discard your changes?', '', 'Discard', renderHome) : renderHome());
  const save = h('button', { class: 'primary', disabled: true, onclick: async () => {
    const changes = Object.fromEntries([...changed].map(i => [i, r.exercises[i].sets.map(s => s.bands.map(({ id, count }) => ({ id, count })))]));
    if (await run(() => api('PUT', '/api/routines', { routineId: r.id, updatedAt: r.updatedAt, changes }), save)) {
      renderHome(); toast(state.demo ? 'Saved in the demo' : 'Saved to Hevy');
    }
  } }, 'Save to Hevy');

  const card = (ex, i) => {
    const el = h('section', { class: 'card', 'aria-label': ex.title }, h('h3', {}, ex.title),
      !ex.tracksWeight && h('p', { class: 'small dim' }, "Hevy doesn't track weight here, so bands go in the note."),
      ex.sets.map((s, si) => {
        const kg = s.bands.length && ex.tracksWeight ? comboKg(s.bands) : ex.tracksWeight ? s.weightKg : null;
        const text = kg != null ? fmt(kg) : s.bands.length ? comboLabel(s.bands) : 'Add bands';
        return setRow(ex, s, si, text, () => { changed.add(i); save.disabled = false; el.replaceWith(card(ex, i)); });
      }));
    return el;
  };
  show(h('div', { class: 'row' }, backButton(leave), h('h1', { class: 'grow' }, r.title), save),
    h('div', { class: 'cards' }, r.exercises.map(card)));
}

function pickBands(start, many, apply) {
  // Use today's weights and drop bands that were removed since.
  let bands = start.map(b => ({ ...state.bands.find(x => x.id === b.id), count: b.count })).filter(b => b.id).map(b => ({ ...b, count: Math.min(b.count, b.qty) }));
  const done = all => { closeSheet(); apply(bands.map(({ qty, ...b }) => b), all); };
  const draw = () => openSheet(
    h('p', { class: 'total', 'aria-live': 'polite' }, fmt(comboKg(bands))),
    h('p', { class: 'combo dim' }, comboLabel(bands)),
    h('div', { class: 'chips' }, state.bands.map(b => {
      const used = bands.find(x => x.id === b.id), c = used?.count ?? 0;
      return h('div', { class: `chip${c ? ' on' : ''}`, style: { '--band': b.color } },
        h('button', { class: 'add', disabled: c >= b.qty, 'aria-label': `Add ${b.name}, ${fmt(b.weightKg)}, ${c} of ${b.qty} used`, onclick: () => { if (used) used.count++; else bands.push({ ...b, count: 1 }); draw(); } },
          h('span', {}, h('strong', {}, b.name, c > 1 && ` ×${c}`), h('br'), fmt(b.weightKg))),
        c > 0 && h('button', { class: 'less', 'aria-label': `Remove one ${b.name}`, onclick: () => { if (--used.count === 0) bands = bands.filter(x => x !== used); draw(); } }, '−'));
    })),
    h('div', { class: 'row' },
      many && h('button', { class: 'grow', onclick: () => done(false) }, 'Just this set'),
      h('button', { class: 'grow primary', onclick: () => done(true) }, many ? 'All sets' : 'Done')));
  draw();
}

// ---- exercises ----
function renderExercises() {
  const picked = new Set(), list = h('div', { class: 'groups' }, ...[4, 2, 3, 4, 3].map(n => h('section', {}, skeleton(n))));
  let exercises = [], room = null;
  const muscles = new Set(); // shown muscles; empty means all
  let hideAdded = false;
  const shown = () => exercises.filter(x => (!muscles.size || muscles.has(x.muscle)) && !(hideAdded && x.added));
  const name = m => (m[0].toUpperCase() + m.slice(1)).replace('_', ' ');
  const message = h('p', { role: 'alert', hidden: true });
  const say = text => { message.textContent = text; message.hidden = !text; };
  const add = h('button', { class: 'primary wide', disabled: true, onclick: async () => {
    say('');
    await run(async () => {
      const { added, error } = await api('POST', '/api/exercises', { keys: [...picked] }).catch(e => { if (e.status !== 401) say(e.message); throw e; });
      if (room != null) room = Math.max(0, room - added.length);
      for (const x of exercises) if (added.includes(x.key)) { x.added = true; picked.delete(x.key); }
      say(error ? `Added ${added.length}. ${error}` : `Added ${added.length} to Hevy${state.demo ? ' (demo)' : ''}. If the Hevy app doesn't show ${added.length === 1 ? 'it' : 'them'}, force stop Hevy and open it again.`);
    }, add);
    draw();
  } }, 'Add to Hevy');
  const all = h('button', { class: 'grow', disabled: true, onclick: () => {
    const left = shown().filter(x => !x.added), clear = left.every(x => picked.has(x.key));
    for (const x of left) clear ? picked.delete(x.key) : picked.add(x.key);
    draw();
  } }, 'Select all');
  const filter = h('button', { class: 'grow', disabled: true, onclick: () => {
    const toggle = (label, on, change) => {
      const b = h('button', { 'aria-pressed': String(on), onclick: () => { change(); b.setAttribute('aria-pressed', String(b.getAttribute('aria-pressed') !== 'true')); draw(); } }, label);
      return b;
    };
    openSheet(h('h3', {}, 'Muscles'),
      h('div', { class: 'options' }, [...new Set(exercises.map(x => x.muscle))].sort().map(m => toggle(name(m), muscles.has(m), () => { muscles.has(m) ? muscles.delete(m) : muscles.add(m); }))),
      h('div', { class: 'options' }, toggle('Hide ones already in Hevy', hideAdded, () => { hideAdded = !hideAdded; })),
      h('div', { class: 'row' },
        h('button', { class: 'grow', onclick: () => { muscles.clear(); hideAdded = false; draw(); closeSheet(); } }, 'Clear'),
        h('button', { class: 'grow primary', onclick: closeSheet }, 'Show')));
  } }, 'Filter');
  function draw() {
    const visible = shown(), left = visible.filter(x => !x.added), filters = muscles.size + hideAdded;
    filter.textContent = filters ? `Filter (${filters})` : 'Filter';
    filter.disabled = !exercises.length;
    add.textContent = picked.size ? `Add ${picked.size} to Hevy` : 'Add to Hevy';
    const over = room != null && picked.size > room;
    add.disabled = !picked.size || over;
    if (over) say(room ? `Free Hevy accounts can have 7 custom exercises, so you have room for ${room} more.` : 'Your free Hevy account already has its 7 custom exercises. Delete one in Hevy or get Hevy Pro to add more.');
    else if (/^(Free|Your free)/.test(message.textContent)) say('');
    all.textContent = left.length && left.every(x => picked.has(x.key)) ? 'Unselect all' : 'Select all';
    all.disabled = !left.length;
    if (!visible.length) return list.replaceChildren(h('p', {}, 'No exercises match.'));
    list.replaceChildren(...[...new Set(visible.map(x => x.muscle))].sort().map(m => h('section', {},
      h('h2', {}, name(m)),
      h('div', { class: 'list' }, visible.filter(x => x.muscle === m).map(x => h('button', {
        id: `x-${x.key}`, class: 'item', disabled: x.added, 'aria-pressed': x.added ? null : String(picked.has(x.key)),
        onclick: () => { picked.has(x.key) ? picked.delete(x.key) : picked.add(x.key); draw(); $(`x-${x.key}`).focus({ preventScroll: true }); },
      }, h('span', { class: 'grow' }, x.title), x.added ? 'In Hevy' : picked.has(x.key) ? '✓' : ''))))));
  }
  show(h('div', { class: 'row' }, backButton(renderHome), h('h1', { class: 'grow' }, 'Band exercises')),
    h('div', { class: 'row tools' }, filter, all),
    list, h('div', { class: 'bar' }, message, add));
  run(async () => {
    try { ({ exercises, room } = await api('GET', '/api/exercises')); draw(); } catch (e) {
      list.replaceChildren(h('button', { onclick: renderExercises }, 'Try again'));
      throw e;
    }
  });
}

// ---- bands & account ----
const SAMPLE = [['Yellow', '#f2c230', 10, 'y'], ['Red', '#e5484d', 20, 'r'], ['Green', '#3aa675', 30, 'g'], ['Blue', '#3b82f6', 40, 'b'], ['Black', '#2b2b2b', 50, 'blk']];
const uid = () => Array.from(crypto.getRandomValues(new Uint8Array(12)), b => b.toString(16).padStart(2, '0')).join('');

const sampleBands = () => SAMPLE.map(([name, color, lb, short]) => ({ id: uid(), name, short, color, weightKg: lb * LB, qty: 1 }));

function renderBands() {
  const first = !state.bands.length;
  const edit = first ? sampleBands() : state.bands.map(b => ({ ...b }));
  let range = state.range, formula = state.formula;
  const rows = h('div'), headRow = h('div');
  let results = []; // [band, cell] for each row's worked-out weight
  /** Each band's weight from its range, in the unit shown, or – while it can't be worked out yet. */
  const refresh = () => {
    let f = null;
    try { f = compile(formula); } catch {}
    for (const [b, cell] of results) {
      const n = f && b.minKg != null && b.maxKg != null && b.minKg <= b.maxKg ? f(toUnit(b.minKg), toUnit(b.maxKg)) : NaN;
      cell.textContent = Number.isFinite(n) && n > 0 ? num(Math.round(n * 10) / 10) : '–';
    }
  };
  /** A box with its own label above it. The label only shows when the bands are cards; otherwise the header names the columns. */
  const field = (area, text, box) => h('div', { class: `field c-${area}` }, h('span', { class: 'label', 'aria-hidden': 'true' }, text), box);
  const weightInput = (b, key, label) => h('input', { value: b[key] != null ? num(toUnit(b[key])) : '', inputmode: 'decimal', 'aria-label': label, oninput: e => { const n = parse(e.target.value); b[key] = n == null ? null : toKg(n); refresh(); } });
  const draw = () => {
    headRow.replaceChildren(h('div', { class: `bandrow bandhead${range ? ' range' : ''}` }, h('span', { class: 'c-col' }, 'Color'), h('span', { class: 'c-name' }, 'Name'), h('span', { class: 'c-short' }, 'Short'),
      range ? [h('span', { class: 'c-min' }, 'Min'), h('span', { class: 'c-max' }, 'Max')] : null, h('span', { class: range ? 'c-calc' : null }, state.unit), h('span', { class: 'c-own' }, 'Own')));
    results = range ? edit.map(b => [b, h('output', { class: 'calc', 'aria-label': `Weight of ${b.name || 'band'}` })]) : [];
    // In range mode on a narrow screen each band is a card of two rows, tinted with its color.
    rows.replaceChildren(...edit.map((b, i) => h('div', { class: `bandrow${range ? ' range' : ''}`, style: { '--band': b.color } },
      field('col', 'Color', h('input', { type: 'color', value: b.color, 'aria-label': `Color of band ${i + 1}`, oninput: e => { b.color = e.target.value; e.target.closest('.bandrow').style.setProperty('--band', b.color); } })),
      field('name', 'Name', h('input', { value: b.name, maxlength: 40, 'aria-label': `Name of band ${i + 1}`, oninput: e => { b.name = e.target.value; } })),
      field('short', 'Short', h('input', { value: b.short ?? '', maxlength: 6, autocapitalize: 'none', 'aria-label': `Shorthand for band ${i + 1}`, oninput: e => { b.short = e.target.value; } })),
      range ? [field('min', 'Min', weightInput(b, 'minKg', `Lowest resistance of band ${i + 1}`)), field('max', 'Max', weightInput(b, 'maxKg', `Highest resistance of band ${i + 1}`)), field('calc', state.unit, results[i][1])]
        : field('weight', state.unit, weightInput(b, 'weightKg', `Weight of band ${i + 1}`)),
      field('own', 'Own', h('input', { value: b.qty ?? '', inputmode: 'numeric', 'aria-label': `How many of band ${i + 1} you own`, oninput: e => { b.qty = parse(e.target.value); } })),
      h('button', { class: 'plain c-x', 'aria-label': `Remove band ${i + 1}`, onclick: () => { edit.splice(i, 1); draw(); } }, '✕'))));
    formulaRow.hidden = !range;
    refresh();
  };
  const valid = text => { try { compile(text); return true; } catch { return false; } };
  const formulaInput = h('input', { value: formula, maxlength: 100, autocapitalize: 'none', spellcheck: 'false', 'aria-label': 'Formula for the weight of a band from its range, using min and max', oninput: e => {
    formula = e.target.value;
    e.target.setAttribute('aria-invalid', String(!valid(formula)));
    refresh();
  } });
  const formulaRow = h('label', { class: 'formula' }, h('span', {}, 'Weight ='), formulaInput);
  const modes = h('div', { class: 'modes', role: 'group', 'aria-label': 'Band weights' }, [['Range', true], ['Single', false]].map(([label, value]) => h('button', { 'aria-pressed': String(value === range), onclick: e => {
    range = value;
    // A band that had one weight starts with that weight as its whole range.
    if (range) for (const b of edit) if (b.minKg == null && b.maxKg == null && b.weightKg) b.minKg = b.maxKg = b.weightKg;
    for (const x of modes.children) x.setAttribute('aria-pressed', String(x === e.currentTarget));
    draw();
  } }, label)));
  draw();
  const units = ['lb', 'kg'].map(u => h('button', { 'aria-pressed': String(u === state.unit), onclick: () => run(async () => {
    state.unit = (await api('PUT', '/api/unit', { unit: u })).unit;
    units.forEach(b => b.setAttribute('aria-pressed', String(b.textContent === u)));
    draw();
  }) }, u));
  const choices = (options, current, save) => {
    const all = options.map(([label, value]) => h('button', { class: 'grow', 'aria-pressed': String(value === current), onclick: e => {
      const button = e.currentTarget;
      run(async () => { await save(value); all.forEach(b => b.setAttribute('aria-pressed', String(b === button))); });
    } }, label));
    return h('div', { class: 'row' }, all);
  };
  const autos = choices([['Off', null], ['Shared', 'public'], ['Private', 'private']], state.auto, async v => { state.auto = (await api('PUT', '/api/auto', { visibility: v })).auto; });
  const save = h('p', {}, h('button', { class: 'primary wide', onclick: async e => {
    if (await run(async () => { ({ bands: state.bands, range: state.range, formula: state.formula } = await api('PUT', '/api/bands', { bands: edit, range, formula })); }, e.currentTarget)) { if (first) renderGuide(); else { renderHome(); toast('Bands saved'); } }
  } }, 'Save bands'));
  show(
    h('div', { class: 'row' }, !first && backButton(renderHome), h('h1', { class: 'grow' }, first ? 'Set up your bands' : 'Bands'), units),
    first && h('p', {}, 'These weights are examples. Change them to match yours.'),
    h('div', { class: 'cols' },
      h('div', {},
        modes, h('div', { class: 'bandlist' }, headRow, rows), formulaRow,
        h('button', { class: 'wide', onclick: () => { edit.push({ id: uid(), name: '', color: '#a3a3a3', weightKg: null, qty: 1 }); draw(); } }, 'Add a band'),
        !first && save),
      h('div', { class: 'settings' }, h('h2', {}, 'Update workouts automatically'), autos,
        h('p', {}, 'New workouts update a few seconds after you finish them in Hevy. Edited workouts update within 15 minutes of saving. Unclear lines get a ! at the start. Fix them in Hevy or here, and for the next 2 hours a fix is picked up within 30 seconds. Shared or private applies to every workout Stretch updates. Shared can show as Followers in Hevy.'),
        first && save,
        !first && h('button', { class: 'wide', style: { 'margin-top': '22px' }, onclick: renderGuide }, 'How to write notes'))),
    first && footer(accountMenu()));
}

function home() { state.bands.length ? renderHome(true) : renderBands(); }

async function boot() {
  const result = new URLSearchParams(location.search).get('login');
  if (result) history.replaceState(null, '', '/');
  try { state = await api('GET', '/api/state'); } catch (e) {
    if (e.status === 401) return renderLogin({ declined: 'You declined the connection, so nothing was shared.', expired: 'That login expired. Try again.', busy: 'Too many login attempts. Try again in 10 minutes.', failed: "Hevy login didn't work. Try again." }[result]);
    return show(h('p', {}, e.message), h('button', { onclick: boot }, 'Try again'));
  }
  home();
}
boot();
