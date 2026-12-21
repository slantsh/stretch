import test from 'node:test';
import assert from 'node:assert/strict';
import { flag, parseNote, unflag } from '../lib/parse.js';
import { bandNote } from '../lib/bands.js';

const owned = [['y', 'Yellow', 1, 'y'], ['r', 'Red', 2, 'r'], ['g', 'Green', 1, 'g'], ['b', 'Blue', 1, 'b'], ['k', 'Black', 1, 'blk'], ['lp', 'Light Purple', 1, 'lp']]
  .map(([id, name, qty, short]) => ({ id, name, qty, short, color: '#000000', weightKg: 1 }));
const N3 = ['normal', 'normal', 'normal'], N2 = N3.slice(1);
const say = s => (s ? [...s].sort((a, b) => a.id.localeCompare(b.id)).flatMap(b => Array(b.count).fill(b.id)).join('+') : '-');
const read = (note, types = N3) => { const r = parseNote(note, owned, types); return r && (r.problem ?? r.sets.map(say).join(' ')); };
const all = combo => `${combo} ${combo} ${combo}`;

test('lines with only bands', () => {
  for (const [note, want] of Object.entries({
    red: 'r', RED: 'r', reds: 'r', 'red!': 'r', 'red band': 'r', 'the red band': 'r', 'just r': 'r', 'red for all 3 sets': 'r', 'r and y for all sets': 'r+y',
    'red + yellow': 'r+y', 'red yellow': 'r+y', 'red,yellow': 'r+y', 'red/yellow': 'r+y', 'red & yellow': 'r+y', 'red, yellow and green': 'g+r+y',
    'b blk': 'b+k', 'B, Blk': 'b+k', 'r+y': 'r+y', 'red + y': 'r+y', 'purple and RED': 'lp+r', lp: 'lp',
    'two reds': 'r+r', '2x red + yellow': 'r+r+y', 'red x2': 'r+r', '2r': 'r+r', rx2: 'r+r', 'red x12': 'r', 'red 12': 'r',
    'Bands: Red + Yellow': 'r+y', '+ red': 'r', '* red yellow': 'r+y',
  })) assert.equal(read(note), all(want), note);
});

test('bands, a comma, then a comment', () => {
  for (const [note, want] of Object.entries({
    'red, slow eccentric': 'r', 'red, felt easy': 'r', 'Red, not bad': 'r', 'red, no pain': 'r', 'red, last set was hard': 'r', 'red,easy': 'r',
    'red + yellow, felt easy': 'r+y', 'red, yellow, felt easy': 'r+y', 'r b, felt easy': 'b+r', 'b, felt hard': 'b', '2 red, hard': 'r+r', 'red band, easy': 'r',
    'red 12 reps, hard': 'r', 'red (12 reps), hard': 'r', '+ red, felt easy': 'r', 'red, did it hurt y': 'r',
  })) assert.equal(read(note), all(want), note);
});

test('reps and emoji are not other words', () => {
  for (const note of ['red 12 reps', 'red (12 reps)', '12 reps red', 'red x 12 reps', 'red x2 reps', 'red 8-12 reps', '🔴 red', 'red 💪🏽', '❤️ red']) assert.equal(read(note), all('r'), note);
  assert.equal(read('2 red 10 reps\nred 8 reps\nblue 6 reps'), 'r+r r b');
});

test('a line for each set', () => {
  for (const [note, want] of Object.entries({
    'red + yellow\nblue\ngreen': 'r+y b g', 'Red + Yellow\nsame\nblue': 'r+y r+y b', 'r\nsame\nb': 'r r b', 'red\n-\nblue': 'r - b',
    'set 1: red\nset 2: blue\nset 3: blue': 'r b b', '1. red\n2. blue\n3) green': 'r b g', 'set 1: b\n2. lp\n3) g': 'b lp g',
    'red, easy\nset 2: red, harder\nblue, failed at 8': 'r r b', 'red\n\nblue\n\nblue\nshoulder felt odd': 'r b b', 'Elbows in\nred + yellow': all('r+y'),
    'Bands:\nRed\nRed\nBlue': 'r r b', 'red\nkeep back straight, the blue one is fraying': all('r'), 'red\nb careful with the elbow': all('r'),
  })) assert.equal(read(note), want, note);
});

test('warm-ups can have a line or be skipped', () => {
  const types = ['warmup', 'normal', 'normal'];
  assert.equal(read('red', types), '- r r');
  assert.equal(read('red\nblue', types), '- r b');
  assert.equal(read('yellow\nred\nblue', types), 'y r b');
});

test('comments without a band are left alone', () => {
  for (const note of ['', 'Elbows tucked, pause on the chest', 'I was tired and bored', 'colored mat', 'same\n-', 'b careful', 'b/c I was tired', 'y did it hurt', 'r12', '12 reps', 'felt strong today', '+ felt easy', '! felt great']) {
    assert.equal(read(note), null, note);
  }
});

test('unclear lines are flagged, not guessed', () => {
  for (const [note, why] of [
    ['red\nblue', /2 lines with bands for 3 sets/], ['set 2: red', /1 line with bands/], ['1. red\n3. blue\n2. red', /don't match/],
    ['set 1 red, set 2 blue', /own line/], ['red then blue', /own line/], ['red, then blue', /own line/], ['red, set 2 blue easier', /own line/],
    ['blue instead of red', /Can't tell/], ['two yellows', /own 1/], ['2b', /own 1/],
    ['red, better than blue', /“blue” comes after other words/], ['red, the blue one is fraying', /“blue” comes after other words/],
    ['red, 10kg db', /another weight beside Red/], ['red, 25 lbs', /another weight/], ['red, plus dumbbells', /another weight/],
  ]) assert.match(read(note) ?? '', why, note);
});

test('a line that looks cut off is flagged instead of counting what is left', () => {
  for (const note of ['yellow,', 'yellow, ', 'yellow +', 'yellow and', 'red, yellow,', 'r +', 'red 12 reps,']) assert.match(read(note), /looks cut off/, note);
  assert.deepEqual(parseNote('red\nyellow,\nred', owned, N3).flagged, [1]);
  for (const note of ['red, felt easy,', 'red, hard and', 'red!']) assert.equal(read(note), all('r'), note);
  assert.equal(read('keep it slow,'), null);
});

test('misspelled or unknown bands are flagged', () => {
  for (const [note, word] of [['yelow', 'yelow'], ['rde', 'rde'], ['bleu', 'bleu'], ['orange', 'orange'], ['red yelow', 'yelow'], ['r grn', 'grn'], ['ylloe + red', 'ylloe'], ['+ red yelow', 'yelow'],
    ['red, yelow', 'yelow'], ['red, bleu felt hard', 'bleu'], ['red purpel', 'purpel'], ['red\nbleu\nred', 'bleu']]) assert.equal(read(note), `“${word}” isn't one of your bands.`, note);
  const more = [...owned, { id: 'o', name: 'Orange', short: 'o', qty: 1 }, { id: 's', name: 'Silver', short: 'slv', qty: 1 }];
  for (const comment of ['felt easy', 'back felt tight', 'last rep was a grind', 'while seated, read the form cues', 'been tired', 'got bored and led with the elbow', 'follow through', 'people were waiting', 'full range', 'slower on the way down', 'pick it up next time']) {
    const r = parseNote(`red, ${comment}`, more, N3);
    assert.deepEqual([r.problem, r.sets.map(say)], [null, ['r', 'r', 'r']], comment);
  }
});

test('a band named only in a comment is flagged with a question', () => {
  for (const [note, name] of [['keep back straight. red', 'Red'], ['red felt easy', 'Red'], ['red felt easy, good', 'Red'], ['blk today', 'Black'], ['face went red', 'Red'], ['the red gym', 'Red'], ['felt easy, red', 'Red'], ['dark red', 'Red'], ['used red and yellow today', 'Red + Yellow']]) {
    const r = parseNote(note, owned, N3);
    assert.deepEqual([r.maybe, r.flagged], [true, [0]], note);
    assert.ok(r.problem.startsWith(`Did you mean ${name}? `), r.problem);
    assert.equal(parseNote(r.problem.match(/“(.*)”/)[1], owned, N3).problem, null, 'what it suggests has to work');
  }
  assert.equal(parseNote('red\nthe blue one is fraying', owned, N2).maybe, true, 'could be meant for set 2');
});

test('the lines to fix are pointed out', () => {
  const rows = (note, types = N3) => parseNote(note, owned, types).flagged;
  assert.deepEqual(rows('warm day\nred\nyelow\nbleu'), [2, 3]);
  assert.deepEqual(rows('red\nblue'), [1]);
  assert.deepEqual(rows('red felt easy\nblue', N2), [0]);
  assert.deepEqual(rows('1. red\n3. blue\n3. red'), [1]);
  assert.deepEqual(rows('Bands:\nRed\nBlue'), [2]);
});

test('flags come off cleanly and never change what a line means', () => {
  for (const [line, flagged] of [['red yelow', '! red yelow'], ['+ red yelow', '! + red yelow'], ['Bands: red then blue', 'Bands: ! red then blue']]) {
    assert.equal(flag(line), flagged);
    assert.equal(unflag(flagged), line);
    assert.equal(unflag(line), line);
  }
  assert.equal(unflag('+! red yelow'), '+ red yelow', 'written by an earlier version');
  assert.equal(read('! red\nblue, ok\n+! red'), 'r b r');
});

test('notes Stretch writes can be read back', () => {
  const use = (...ids) => ids.map(id => ({ ...owned.find(b => b.id === id), count: 1 }));
  for (const sets of [[use('r', 'y'), use('r', 'y'), use('r', 'y')], [use('r'), use('r'), use('b', 'lp')], [use('r'), [], use('b')]]) {
    assert.equal(read(bandNote(sets)), sets.map(s => (s.length ? say(s) : '-')).join(' '));
  }
});
