import test from 'node:test';
import assert from 'node:assert/strict';
import { TEAMS } from '../js/data.js';
import { createGame, resolvePitch, getPitcher, getBatter } from '../js/engine.js';
import { chartGroups, pitchResult, tendency } from '../js/chart.js';

const start = () => createGame(TEAMS[0], TEAMS[1]);
const take = (s, y = 0) => resolvePitch(s, {
  type: 'fastball', zone: { x: 1, y: 1 }, loc: { x: 0, y, kmh: 145 },
}, null).state;

test('配球分析は確定した球だけを表示、試合記録を書き換えない', () => {
  const state = start();
  state.log.push({ kind: 'sub' }, { kind: 'ibb', pitch: null });
  state.pending = { event: { pitch: { loc: { x: 1, y: 1 } } } };
  const original = structuredClone(state);
  const data = chartGroups(state);
  assert.equal(data.plates[0].events.length, 0);
  assert.equal(data.pitchers[0].events.length, 0);
  assert.deepEqual(original, state);
});

test('三振で打席を分割し投手通算には残す。攻守交代後は新しい投手を先頭にする', () => {
  let state = start();
  const starter = getPitcher(state);
  const batter = getBatter(state);
  for (let i = 0; i < 3; i++) state = take(state);
  state = take(state, 2);
  const data = chartGroups(state);
  assert.equal(data.plates[0].events.length, 1);
  assert.equal(data.plates[1].events.length, 3);
  assert.ok(data.plates[1].label.includes(batter.name));
  assert.match(data.plates[1].label, /1回表.*見逃し三振/);
  assert.deepEqual(data.pitchers[0].events[2].pitch.count, { balls: 0, strikes: 2 });
  assert.equal(data.pitchers[0].events.length, 4);
  for (let i = 0; i < 6; i++) state = take(state);
  const next = chartGroups(state);
  assert.equal(next.pitchers[0].events.length, 0);
  assert.ok(next.pitchers[1].label.includes(starter.name));
  assert.equal(next.pitchers[1].events.length, 10);
  assert.equal(next.plates[0].events.length, 0);
});

test('打席途中の継投でも打席を分けず、投手ごとには区別する', () => {
  const before = take(start());
  before.pitcherIndex.home = 1;
  before.log.push({ kind: 'sub' });
  const after = chartGroups(take(before, 2));
  assert.equal(after.plates.length, 1);
  assert.equal(after.plates[0].events.length, 2);
  assert.deepEqual(after.pitchers.map(p => p.events.length), [1, 1]);
});

test('直近8球のみで、高低・ボール球への反応を集計する', () => {
  const high = { pitch: { type: 'fastball', loc: { x: 1.5, y: -1 } } };
  const low = { pitch: { type: 'splitter', loc: { x: 0, y: 2 } }, swing: true };
  assert.match(tendency([low, ...Array(6).fill(high), low, { ...low, swing: false }]),
    /直近8球.*ストレート 6球.*高め 6球・低め 2球.*1\/2/);
  assert.equal(pitchResult({ kind: 'hit', bases: 2 }), '二塁打');
  assert.equal(pitchResult({ kind: 'strikeout', swing: true }), '空振り三振');
  assert.equal(pitchResult({ kind: 'strikeout', swing: true, buntFoulOut: true }), 'バント三振');
});
