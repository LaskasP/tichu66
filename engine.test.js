const test = require('node:test');
const assert = require('node:assert/strict');
const engine = require('./engine.js');

const players = ['Ada', 'Bo', 'Cy', 'Dee', 'Eli', 'Flo'];
const copy = value => JSON.parse(JSON.stringify(value));
const score = (a, b, note = '') => ({ a, b, note });
const rotate = order => [order[order.length - 1], ...order.slice(0, -1)];

test('timer excludes pauses, survives JSON reload, and archives total time only on a win', () => {
  let s = session(5);
  engine.toggleTimer(s, 1000);
  assert.equal(engine.elapsed(s, 6500), 5500);
  engine.toggleTimer(s, 6500);
  assert.equal(engine.elapsed(s, 20000), 5500);
  engine.toggleTimer(s, 30000);
  s = engine.migrate(copy(s));
  s.hands.push(score(100, 0));
  assert.equal(engine.complete(s, 32000), false);
  assert.equal(engine.elapsed(s, 32000), 7500);
  s.hands.push(score(400, 0));
  assert.equal(engine.complete(s, 35000), true);
  assert.equal(s.games[0].durationMs, 10500);
  assert.equal('timer' in s, false);
  assert.equal(engine.elapsed(s, 90000), 0);
  assert.deepEqual(engine.migrate(copy(s)), s);
  engine.reopen(s);
  s.hands.pop();
  assert.deepEqual(s.timer, { elapsedMs: 10500, startedAt: null });
  engine.toggleTimer(s, 100000);
  s.hands.push(score(400, 0));
  engine.complete(s, 102000);
  assert.equal(s.games[0].durationMs, 12500);
});

test('untimed history keeps the existing JSON contract and zero is a valid timed duration', () => {
  const s = session(5);
  finish(s);
  assert.equal('durationMs' in s.games[0], false);
  assert.equal('timer' in s, false);
  engine.reopen(s);
  assert.equal('timer' in s, false);
  engine.toggleTimer(s, 1000);
  engine.complete(s, 1000);
  assert.equal(s.games[0].durationMs, 0);
  assert.equal(engine.valid(s), true);
});

test('optional timing fields reject corrupt data without requiring timing in old backups', () => {
  for (const timer of [null, {}, { elapsedMs: -1, startedAt: null }, { elapsedMs: 0, startedAt: 'now' }, { elapsedMs: 0.5, startedAt: null }]) {
    assert.equal(engine.valid({ ...session(5), timer }), false);
  }
  const s = session(5);
  finish(s);
  for (const durationMs of [-1, null, '1000', 1.5, Infinity]) {
    s.games[0].durationMs = durationMs;
    assert.equal(engine.valid(s), false);
  }
  delete s.games[0].durationMs;
  assert.equal(engine.valid(s), true);
});

function session(n, mode = 'rotating', target = 500) {
  return engine.create({ name: 'Friday table', players: players.slice(0, n), mode, target });
}

function finish(s) {
  s.hands.push(score(s.target, 0, 'Winning hand'));
  assert.equal(engine.complete(s), true);
  assert.equal(engine.valid(s), true);
}

test('shuffle rotation starts at any active seat and wraps around alternating teams', t => {
  const random = t.mock.method(Math, 'random');
  const clockwise = [0, 2, 1, 3];
  for (const [first, start] of clockwise.entries()) {
    random.mock.mockImplementation(() => (start + 0.5) / 4);
    const s = session(6);
    for (let i = 0; i <= 4; i++) {
      assert.equal(engine.shuffleSeat(s), clockwise[(first + i) % 4]);
      s.hands.push(score(50, 50));
    }
  }
});

test('shuffle rotation survives reload, substitutions and undo across matches', t => {
  const random = t.mock.method(Math, 'random', () => 0.55);
  const s = session(5);
  assert.equal(engine.shuffleSeat(s), 2);
  s.hands.push(score(100, 0));
  assert.equal(engine.shuffleSeat(engine.migrate(copy(s))), 1);
  const incoming = s.order[4];
  engine.changeSeat(s, 1, incoming);
  assert.equal(s.order[engine.shuffleSeat(s)], incoming);

  random.mock.mockImplementation(() => 0.9);
  finish(s);
  assert.equal(engine.shuffleSeat(s), 3);
  const reopened = engine.migrate(copy(s));
  engine.reopen(reopened);
  reopened.hands.pop();
  assert.equal(engine.shuffleSeat(reopened), 1);
  assert.equal(reopened.order[engine.shuffleSeat(reopened)], incoming);

  delete reopened.firstShuffleSeat;
  assert.equal(engine.shuffleSeat(engine.migrate(copy(reopened))), 2);
});

test('mid-match substitutions preserve scores and credit the finishing lineup', () => {
  for (const n of [5, 6]) {
    const s = session(n);
    s.hands.push(score(100, 0, 'Before substitution'));
    const before = copy(s), outgoing = s.order[0], incoming = s.order[4];
    assert.equal(engine.changeSeat(s, 4, outgoing), true);
    assert.equal(s.order[0], incoming);
    assert.equal(s.order[4], outgoing);
    assert.deepEqual(s.hands, before.hands);
    assert.deepEqual(s.seed, before.seed);
    assert.equal(engine.valid(s), true);
    const finishingLineup = [...s.order];
    finish(s);
    assert.deepEqual(s.games[0].lineup, finishingLineup);
    assert.deepEqual(engine.migrate(copy(s)), s);
    assert.equal(engine.changeSeat(s, 4, s.order[0]), true, 'changes remain available after completed matches');
    assert.deepEqual(s.games[0].lineup, finishingLineup, 'past results stay with their finishing lineup');
  }
});

test('fixed six-player substitutions move intact pairs without changing saved pair identities', () => {
  const s = session(6, 'fixed');
  s.hands.push(score(75, 25));
  assert.equal(engine.changeSeat(s, 4, 1), true);
  assert.deepEqual(s.order, [5, 4, 2, 3, 1, 0]);
  assert.deepEqual(s.seed, [0, 1, 2, 3, 4, 5]);
  assert.equal(engine.valid(s), true);
  finish(s);
  assert.deepEqual(s.games[0].lineup, [5, 4, 2, 3, 1, 0]);
});

test('seat changes reject invalid selections and retain four-player match locks', () => {
  const s = session(4), before = copy(s);
  for (const args of [[-1, 0], [4, 0], [0, 4], [0, NaN]]) assert.equal(engine.changeSeat(s, ...args), false);
  assert.deepEqual(s, before);
  s.hands.push(score(50, 50));
  assert.equal(engine.changeSeat(s, 0, 2), false);
});

function v2Backup() {
  return {
    version: 2,
    players: players.slice(0, 5),
    order: [3, 1, 4, 0, 2],
    target: 1000,
    hands: [
      { a: 200, b: -100, note: 'Grand Tichu ✓', date: '2026-11-01T10:00:00Z', scoring: { bonusA: 200, bonusB: 0 } },
      { a: 50, b: 50, note: '', date: '2026-11-01T10:05:00Z' },
    ],
    games: [
      { lineup: [0, 2, 1, 4, 3], target: 500, hands: [score(450, 450, 'Level'), score(100, 0, 'Finished')] },
      { lineup: [4, 0, 2, 1, 3], target: 1000, hands: [score(-100, 1000, 'Team B wins')] },
    ],
    legacy: [{ a: 60, b: 40, note: 'Earlier format', order: [2, 0, 4, 1, 3], date: '2026-10-01' }],
  };
}

test('v2 unfinished import preserves exact fields, metadata and all history without mutating input', () => {
  const raw = v2Backup();
  const before = copy(raw);
  const imported = engine.migrate(raw, 'Imported Friday');
  assert.equal(typeof imported.id, 'string');
  assert.ok(imported.id.length > 0);
  assert.deepEqual(imported, {
    ...before, version: 3, id: imported.id, name: 'Imported Friday',
    mode: 'rotating', seed: before.order,
  });
  assert.equal(engine.valid(imported), true);
  assert.deepEqual(engine.totals(imported.hands), [250, -50]);
  assert.deepEqual(raw, before);
  imported.hands[0].scoring.bonusA = 0;
  imported.games[0].hands[0].note = 'Changed';
  imported.legacy[0].order.reverse();
  imported.players[0] = 'Changed';
  imported.seed.reverse();
  assert.deepEqual(imported.order, before.order, 'seed and current order must be independent');
  assert.deepEqual(raw, before, 'nested imported data must not alias the backup');
});

test('five players: next rotates the original current lineup, including after v2 import', () => {
  const s = engine.migrate(v2Backup());
  let expected = [3, 1, 4, 0, 2];
  for (let i = 0; i < 10; i++) {
    const before = copy(s);
    const upcoming = rotate(expected);
    assert.deepEqual(engine.next(s), upcoming);
    assert.deepEqual(s, before, 'preview must not mutate the session');
    const preview = engine.next(s);
    preview.reverse();
    assert.deepEqual(s, before, 'preview must not alias the current lineup');
    finish(s);
    assert.deepEqual(s.games.at(-1).lineup, expected);
    assert.deepEqual(s.order, upcoming);
    expected = upcoming;
  }
  assert.deepEqual(s.order, [3, 1, 4, 0, 2]);
});

test('four players keep the same teams and lineup after every completion', () => {
  const s = session(4);
  assert.equal(s.mode, 'fixed');
  s.seed = [2, 0, 3, 1];
  s.order = [...s.seed];
  for (let i = 0; i < 8; i++) {
    assert.deepEqual(engine.next(s), [2, 0, 3, 1]);
    finish(s);
    assert.deepEqual(s.order, [2, 0, 3, 1]);
    assert.deepEqual(s.games[i].lineup, [2, 0, 3, 1]);
  }
});

test('six fixed players cycle three intact pairs through A, B and resting', () => {
  const s = session(6, 'fixed');
  s.seed = [4, 1, 5, 0, 3, 2];
  const cycle = [
    [4, 1, 5, 0, 3, 2],
    [5, 0, 3, 2, 4, 1],
    [3, 2, 4, 1, 5, 0],
  ];
  s.order = [...cycle[0]];
  for (let i = 0; i < 9; i++) {
    assert.deepEqual(s.order, cycle[i % 3]);
    assert.deepEqual(engine.next(s), cycle[(i + 1) % 3]);
    finish(s);
    assert.deepEqual(s.games[i].lineup, cycle[i % 3]);
    assert.deepEqual(s.order, cycle[(i + 1) % 3]);
  }
});

test('six rotating players: over 15 matches each plays 10, rests 5 and partners everyone twice', () => {
  const s = session(6);
  s.seed = [3, 0, 5, 2, 1, 4];
  s.order = engine.lineupAt(s, 0);
  const first = [...s.order];
  const plays = Array(6).fill(0);
  const rests = Array(6).fill(0);
  const partners = Array.from({ length: 6 }, () => Array(6).fill(0));
  const lineups = [];
  for (let i = 0; i < 15; i++) {
    const lineup = [...s.order];
    lineups.push(lineup);
    assert.deepEqual([...lineup].sort(), [0, 1, 2, 3, 4, 5]);
    for (const p of lineup.slice(0, 4)) plays[p]++;
    for (const p of lineup.slice(4)) rests[p]++;
    for (const [a, b] of [lineup.slice(0, 2), lineup.slice(2, 4)]) {
      partners[a][b]++;
      partners[b][a]++;
    }
    const upcoming = engine.next(s);
    finish(s);
    assert.deepEqual(s.games[i].lineup, lineup);
    assert.deepEqual(s.order, upcoming);
  }
  assert.equal(new Set(lineups.map(lineup => JSON.stringify(lineup))).size, 15);
  assert.deepEqual(plays, [10, 10, 10, 10, 10, 10]);
  assert.deepEqual(rests, [5, 5, 5, 5, 5, 5]);
  for (let a = 0; a < 6; a++) {
    for (let b = 0; b < 6; b++) assert.equal(partners[a][b], a === b ? 0 : 2, `partners ${a}, ${b}`);
  }
  assert.deepEqual(s.order, first, 'the schedule repeats after 15 matches');
  for (const expected of lineups) {
    assert.deepEqual(s.order, expected);
    finish(s);
  }
});

for (const [n, mode, target] of [[4, 'fixed', 500], [5, 'rotating', 1000], [6, 'fixed', 1000], [6, 'rotating', 500]]) {
  test(`JSON roundtrip resumes preview and completion: ${n} players, ${mode}, target ${target}`, t => {
    t.mock.method(Math, 'random', () => 0.5);
    const original = session(n, mode, target);
    for (let i = 0; i < 4; i++) finish(original);
    original.hands.push({ ...score(200, -100, 'In progress'), scoring: { bonusA: 200 }, date: '2026-11-16' });
    original.legacy.push({ a: 20, b: 80, note: 'Archived hand' });
    const exported = copy(original);
    const resumed = engine.migrate(JSON.parse(JSON.stringify(original)));
    assert.deepEqual(resumed, exported);
    assert.deepEqual(engine.next(resumed), engine.next(original));
    assert.equal(engine.complete(resumed), false);
    assert.deepEqual(resumed, exported, 'an unfinished match must survive a completion attempt');
    for (let i = 0; i < 16; i++) {
      const expectedNext = engine.next(original);
      finish(original);
      finish(resumed);
      assert.deepEqual(resumed.order, expectedNext);
      assert.deepEqual(resumed, original);
    }
    assert.deepEqual(engine.migrate(copy(resumed)), resumed, 'completed history can be imported again');
  });
}

test('unsupported backup versions are rejected without changing the input', () => {
  for (const version of [0, -1, 4, 99, '2', null]) {
    const raw = { ...v2Backup(), version };
    const before = copy(raw);
    assert.throws(() => engine.migrate(raw), /Unsupported backup version/);
    assert.deepEqual(raw, before);
  }
});

test('malformed and corrupt backups are rejected', async t => {
  for (const raw of [null, undefined, false, 42, 'not JSON', [], {}]) {
    assert.throws(() => engine.migrate(raw));
  }
  const corruptions = {
    'empty id': s => { s.id = ''; },
    'blank name': s => { s.name = '  '; },
    'name too long': s => { s.name = 'x'.repeat(81); },
    'unsupported player count': s => { s.players.pop(); },
    'blank player': s => { s.players[0] = ''; },
    'player too long': s => { s.players[0] = 'x'.repeat(41); },
    'invalid mode': s => { s.mode = 'random'; },
    'duplicate seed': s => { s.seed[0] = s.seed[1]; },
    'out of range order': s => { s.order[0] = 6; },
    'fractional order': s => { s.order[0] = 0.5; },
    'resting shuffle seat': s => { s.firstShuffleSeat = 4; },
    'invalid archived shuffle seat': s => {
      finish(s);
      s.games[0].firstShuffleSeat = null;
    },
    'unsupported target': s => { s.target = 750; },
    'missing hands': s => { delete s.hands; },
    'non-five score': s => { s.hands = [score(51, 50)]; },
    'string score': s => { s.hands = [score('50', 50)]; },
    'non-finite score': s => { s.hands = [score(Infinity, 50)]; },
    'missing note': s => { s.hands = [{ a: 50, b: 50 }]; },
    'null hand': s => { s.hands = [null]; },
    'unarchived winner': s => { s.hands = [score(500, 0)]; },
    'winner followed by tie': s => { s.hands = [score(500, 0), score(0, 500)]; },
    'missing games': s => { delete s.games; },
    'unfinished archived game': s => { s.games = [{ lineup: [...s.order], target: 500, hands: [score(100, 0)] }]; },
    'tied archived game': s => { s.games = [{ lineup: [...s.order], target: 500, hands: [score(500, 500)] }]; },
    'archived game continued after win': s => { s.games = [{ lineup: [...s.order], target: 500, hands: [score(500, 0), score(100, 0)] }]; },
    'invalid archived lineup': s => { s.games = [{ lineup: [0, 0, 2, 3, 4], target: 500, hands: [score(500, 0)] }]; },
    'invalid archived target': s => { s.games = [{ lineup: [...s.order], target: 750, hands: [score(1000, 0)] }]; },
    'missing legacy': s => { delete s.legacy; },
    'null legacy entry': s => { s.legacy = [null]; },
  };
  for (const [name, corrupt] of Object.entries(corruptions)) {
    await t.test(name, () => {
      const raw = session(5);
      corrupt(raw);
      assert.equal(engine.valid(raw), false);
      assert.throws(() => engine.migrate(raw), /Invalid session/);
    });
  }
  for (const n of [4, 6]) {
    const raw = session(n, 'fixed');
    [raw.order[1], raw.order[2]] = [raw.order[2], raw.order[1]];
    assert.equal(engine.valid(raw), false, 'fixed teams cannot be split');
    assert.throws(() => engine.migrate(raw), /Invalid session/);
  }
  const brokenV2 = v2Backup();
  brokenV2.order = [0, 1, 2, 3, 3];
  assert.throws(() => engine.migrate(brokenV2), /Invalid five-player backup/);
  const missingHistory = v2Backup();
  delete missingHistory.games;
  assert.throws(() => engine.migrate(missingHistory), /Invalid backup/);
});

for (const target of [500, 1000]) {
  for (const winner of ['A', 'B']) {
    test(`tie at target ${target} continues until team ${winner} takes the lead`, () => {
      const s = session(5, 'rotating', target);
      s.hands.push(score(target, target, 'Tied at target'));
      assert.equal(engine.won(s.hands, target), false);
      assert.equal(engine.valid(s), true);
      const tied = copy(s);
      assert.equal(engine.complete(s), false);
      assert.deepEqual(s, tied);
      assert.deepEqual(engine.migrate(copy(s)), tied);
      s.hands.push(score(100, 100, 'Still tied above target'));
      assert.equal(engine.won(s.hands, target), false);
      assert.equal(engine.complete(s), false);
      assert.equal(engine.valid(s), true);
      s.hands.push(winner === 'A' ? score(5, -5, 'Decider') : score(-5, 5, 'Decider'));
      const completedHands = copy(s.hands);
      const next = engine.next(s);
      assert.equal(engine.won(s.hands, target), true);
      assert.equal(engine.complete(s), true);
      assert.deepEqual(s.games, [{ lineup: tied.order, target, hands: completedHands, firstShuffleSeat: tied.firstShuffleSeat }]);
      assert.deepEqual(s.hands, []);
      assert.deepEqual(s.order, next);
      assert.equal(engine.valid(s), true);
      const completed = copy(s);
      assert.equal(engine.complete(s), false, 'completion must not archive the same match twice');
      assert.deepEqual(s, completed);
    });
  }
}
