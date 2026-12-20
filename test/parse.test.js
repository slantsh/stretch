import test from 'node:test';
import assert from 'node:assert/strict';
import { flag, parseNote, unflag } from '../lib/parse.js';
import { bandNote } from '../lib/bands.js';

const owned = [['y', 'Yellow', 1, 'y'], ['r', 'Red', 2, 'r'], ['g', 'Green', 1, 'g'], ['b', 'Blue', 1, 'b'], ['k', 'Black', 1, 'blk'], ['lp', 'Light Purple', 1, 'lp']].map(([id, name, qty, short]) => ({ id, name, qty, short, color: '#000000', weightKg: 1 }));
const N3 = ['normal', 'normal', 'normal'];
const say = s => (s ? [...s].sort((a, b) => a.id.localeCompare(b.id)).flatMap(b => Array(b.count).fill(b.id)).join('+') : '-');
const read = (note, types = N3, marker) => { const r = parseNote(note, owned, types, marker); return r && (r.problem ?? r.sets.map(say).join(' ')); };

for (const [note, want] of Object.entries({
  'red': 'r r r',
  '+ red and yellow today, felt good': 'r+y r+y r+y',
  '+red felt easy': 'r r r',
  '+ red yellow\n+ red yellow, hard\nred': 'r+y r+y r',
  'set 1: + b, easy\n+ set 2: b grindy\n3. r': 'b b r',
  '+ yellow': 'y y y',
  '+ b careful': 'b b b',
  'red\nthe blue one is fraying': 'r r r',
  'red, yellow and green': 'g+r+y g+r+y g+r+y',
  'red for all 3 sets': 'r r r',
  'red + yellow\nblue\ngreen': 'r+y b g',
  'Red + Yellow\nsame\nblue': 'r+y r+y b',
  'set 1: red\nset 2: blue\nset 3: blue': 'r b b',
  '1. red\n2. blue\n3) green': 'r b g',
  'Elbows in\nred + yellow': 'r+y r+y r+y',
  'red\n\nblue\n\nblue\nshoulder felt odd': 'r b b',
  'red\n-\nblue': 'r - b',
  'two reds': 'r+r r+r r+r',
  '2x red + yellow': 'r+r+y r+r+y r+r+y',
  'red x2': 'r+r r+r r+r',
  'red x12\nred x10\nyellow x12': 'r r y',
  'purple and RED': 'lp+r lp+r lp+r',
  'red yellow': 'r+y r+y r+y',
  'red,yellow': 'r+y r+y r+y',
  'b blk': 'b+k b+k b+k',
  'B, Blk': 'b+k b+k b+k',
  'r+y\nr y\nr,y': 'r+y r+y r+y',
  'r/y': 'r+y r+y r+y',
  '2r y\nrx2\nr x12': 'r+r+y r+r r',
  'red + y': 'r+y r+y r+y',
  'set 1: b\n2. lp\n3) g': 'b lp g',
  'r and y for all sets': 'r+y r+y r+y',
  'just r': 'r r r',
  '+ blk today, felt heavy': 'k k k',
  'r\nsame\nb': 'r r b',
  'b careful with the elbow\nred': 'r r r',
  'Bands: Red + Yellow': 'r+y r+y r+y',
  'Bands:\nRed\nRed\nBlue': 'r r b',
})) test(`reads: ${note.replaceAll('\n', ' / ')}`, () => assert.equal(read(note), want ?? null));

test('notes without bands are left alone', () => {
  for (const note of ['', 'Elbows tucked, pause on the chest', 'I was tired and bored', 'colored mat', 'same\n-', 'b careful', 'b/c I was tired', 'y did it hurt', 'r12']) assert.equal(read(note), null, note);
});

test('unclear notes are flagged, not guessed', () => {
  assert.match(read('red\nblue'), /2 lines with bands for 3 sets/);
  assert.match(read('set 1 red, set 2 blue'), /own line/);
  assert.match(read('red then blue'), /own line/);
  assert.match(read('set 2: red'), /1 line with bands/);
  assert.match(read('1. red\n3. blue\n2. red'), /don't match/);
  assert.match(read('blue instead of red'), /Can't tell/);
  assert.match(read('two yellows'), /own 1/);
  assert.match(read('red felt easy\nblue', ['normal', 'normal']), /Did you mean Red\?/);
  assert.match(read('+ blue instead of red, ouch'), /“red” comes after other words/);
  assert.match(read('+ yelow'), /isn't one of your bands/);
  assert.match(read('red\n+ yelow', ['normal', 'normal']), /isn't one of your bands/);
  assert.equal(read('red!'), 'r r r');
  assert.match(read('2b'), /own 1/);
});

test('misspelled or unknown bands are flagged, with or without the marker', () => {
  for (const [note, word] of [['+ red yelow', 'yelow'], ['+ red, bleu', 'bleu'], ['+ rde blue', 'rde'], ['+ red grn', 'grn'], ['+ red purpel', 'purpel'], ['+ red orange', 'orange'], ['+ red ylloe, hard', 'ylloe'], ['red yelow', 'yelow'], ['yelow', 'yelow'], ['r grn', 'grn'], ['ylloe + red', 'ylloe'], ['red\nbleu\nred', 'bleu'], ['orange', 'orange']]) {
    assert.equal(read(note), `“${word}” isn't one of your bands.`);
  }
  const more = [...owned, { id: 'o', name: 'Orange', short: 'o', qty: 1 }, { id: 's', name: 'Silver', short: 'slv', qty: 1 }];
  for (const note of ['+ red, full range', '+ red, slower on the way down', '+ red, pick it up next time']) assert.equal(parseNote(note, more, N3).problem, null, note);
  for (const note of ['+ red, felt easy', '+ red, back felt tight', '+ red, last rep was a grind', '+ red while seated, read the form cues', '+ red, been tired', '+ red, got bored and led with the elbow', '+ red, follow through', '+ red, people were waiting', 'red\nyelow was too easy']) assert.equal(read(note), 'r r r', note);
});

test('bands come right after the marker, then the comment', () => {
  for (const note of ['+ used red', '+ the red one', '+ dark red', '+ no red', '+ felt easy with red', '+ 3 sets of red']) assert.match(read(note), /Put the bands right after the \+/, note);
  for (const note of ['+ red, better than blue', '+ red then blue', '+ red and then blue', '+ red, next time blk']) assert.match(read(note), /comes after other words/, note);
  for (const [note, want] of Object.entries({
    '+ red and blue, not bad': 'b+r', '+ red, no pain': 'r', '+ r b felt ok': 'b+r', '+ red, y did it hurt': 'r+y', '+ red, did it hurt y': 'r', '+ 2 red, yellow x10 hard': 'r+r+y',
    '+ red, last set was hard': 'r', '+red/blue easy': 'b+r', '+ red band, easy': 'r', '+ red with blue, easy': 'b+r',
  })) assert.equal(read(note), [want, want, want].join(' '), note);
  assert.match(read('* the red one', N3, '*'), /right after the \*/);
});

test('the lines to fix are pointed out, and old flags are ignored', () => {
  const rows = (note, types = N3) => parseNote(note, owned, types).flagged;
  assert.deepEqual(rows('warm day\nred\n+ yelow\n+ bleu'), [2, 3]);
  assert.deepEqual(rows('red\nblue'), [1]);
  assert.deepEqual(rows('red felt easy\nblue', ['normal', 'normal']), [0]);
  assert.deepEqual(rows('1. red\n3. blue\n3. red'), [1]);
  assert.deepEqual(rows('Bands:\nRed\nBlue'), [2]);
  assert.equal(read('+! yellow, easy'), 'y y y');
  assert.equal(read('! red\nblue\n+!red'), 'r b r');
  assert.match(read('+! felt great'), /No band found/);
  assert.equal(read('! felt great'), null);
});

test('flags go at the start and come off cleanly', () => {
  for (const [line, flagged, marker] of [['+ red yelow', '+! red yelow'], ['+red yelow', '+!red yelow'], ['red then blue', '! red then blue'], ['set 1 + yelow', '! set 1 + yelow'],
    ['Bands: red then blue', 'Bands: ! red then blue'], ['* yelow', '*! yelow', '*'], ['+ yelow', '! + yelow', '*']]) {
    assert.equal(flag(line, marker), flagged);
    assert.equal(unflag(flagged), line);
    assert.equal(unflag(line), line);
  }
});

test('reps and emoji beside a band are fine', () => {
  for (const note of ['red 12 reps', 'red (12 reps)', '12 reps red', 'red x 12 reps', 'red x2 reps', 'red 8-12 reps', '🔴 red', 'red 💪🏽', '+ red 12 reps, hard', '❤️ red']) assert.equal(read(note), 'r r r', note);
  assert.equal(read('2 red 10 reps\nred 8 reps\nblue 6 reps'), 'r+r r b');
  assert.equal(read('12 reps'), null);
});

test('a band named only in a comment is flagged with a question', () => {
  for (const [note, name] of [['red, 10kg db', 'Red'], ['keep back straight. red', 'Red'], ['red felt easy', 'Red'], ['blk today', 'Black'], ['my face went red', 'Red'], ['used red and yellow today', 'Red + Yellow']]) {
    const r = parseNote(note, owned, N3);
    assert.deepEqual([r.maybe, r.flagged], [true, [0]], note);
    assert.ok(r.problem.startsWith(`Did you mean ${name}? `), r.problem);
    const fix = r.problem.match(/“(.*)”/)[1]; // what it suggests has to work
    assert.equal(parseNote(fix, owned, N3).problem, null, fix);
  }
  assert.equal(parseNote('red\nthe blue one is fraying', owned, ['normal', 'normal']).maybe, true, 'could be meant for set 2');
  assert.equal(read('red\nkeep back straight, the blue one is fraying'), 'r r r', 'a clear line wins');
  assert.equal(parseNote('red yelow', owned, N3).maybe, undefined);
  for (const note of ['b careful', 'keep back straight', 'felt strong today']) assert.equal(read(note), null, note);
});

test('the marker can be changed', () => {
  assert.equal(read('* red, felt easy', N3, '*'), 'r r r');
  assert.match(read('+ red, felt easy', N3, '*'), /Start the line with “\* red”/);
  assert.equal(read('# 2 reds ok', N3, '#'), 'r+r r+r r+r');
});

test('warm-ups can have a line or be skipped', () => {
  const types = ['warmup', 'normal', 'normal'];
  assert.equal(read('red', types), '- r r');
  assert.equal(read('red\nblue', types), '- r b');
  assert.equal(read('yellow\nred\nblue', types), 'y r b');
});

test('notes Stretch writes can be read back', () => {
  const use = (...ids) => ids.map(id => ({ ...owned.find(b => b.id === id), count: 1 }));
  for (const sets of [[use('r', 'y'), use('r', 'y'), use('r', 'y')], [use('r'), use('r'), use('b', 'lp')], [use('r'), [], use('b')]]) {
    assert.equal(read(bandNote(sets)), sets.map(s => (s.length ? say(s) : '-')).join(' '));
  }
});
