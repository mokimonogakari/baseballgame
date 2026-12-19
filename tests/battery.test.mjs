import { test } from 'node:test';
import assert from 'node:assert/strict';
import { TEAMS } from '../js/data.js';
import {
  createGame, getPitcher, batteryReport, resolvePitch, intentionalWalk, choosePitch, chooseSwing,
} from '../js/engine.js';

const start = () => createGame(TEAMS[1], TEAMS[0]);
const fast = { type: 'fastball', zone: { x: 1, y: 0 }, loc: { x: 0, y: -1 } };
const low = { type: 'curve', zone: { x: 1, y: 2 }, loc: { x: 0, y: 1 } };

test('配球記録は投球前のイニングとカウントを保持し、申告敬遠は球数に含まない', () => {
  let state = start();
  state.outs = 2;
  for (let i = 0; i < 3; i++) {
    state = resolvePitch(state, fast, null, () => 0.6).state;
    const e = state.log[i];
    assert.deepEqual(e.pitch.count, { balls: 0, strikes: i });
    assert.equal(e.inning, 1);
    assert.equal(e.half, 'top');
  }
  assert.equal(state.half, 'bottom');
  assert.equal(batteryReport(state).seen, 0);
  const { state: next, event } = intentionalWalk(state);
  assert.equal(event.inning, 1);
  assert.equal(event.half, 'bottom');
  assert.equal(batteryReport(next).seen, 0);
});

test('現投手が投じた直近8球だけを対象とし、交代や盗塁は数えない', () => {
  const state = start();
  for (let i = 0; i < 10; i++) {
    const pitch = [2, 3, 5, 6, 7].includes(i) ? low : fast;
    state.log.push({ pitcher: getPitcher(state).id, pitch: { ...pitch, loc: { ...pitch.loc, inZone: true } } });
    state.log.push({ kind: 'steal' });
  }
  const report = batteryReport(state);
  assert.equal(report.seen, 8);
  assert.equal(report.high, 3);
  assert.equal(report.low, 5);
  assert.equal(report.readType, 'curve');
  assert.equal(report.streak, 2);
  state.pitcherIndex.home = 1;
  assert.equal(batteryReport(state).seen, 0);
});

test('3連投を読むと同じ速球には合い、緩い球に早く出る。追い込まれると決め打ちを控える', () => {
  let state = start();
  for (let i = 0; i < 3; i++) state = resolvePitch(state, fast, null, () => 0.5).state;
  const initial = { ...state, log: [] };
  assert.equal(batteryReport(state).readType, 'fastball');
  // 同じ乱数の下で、履歴がある時だけタイミングと高さに差が出る。
  const swing = (s, pitch) => chooseSwing(s, pitch, () => 0.125);
  const expected = swing(state, fast);
  assert.ok(Math.abs(expected.timing) < Math.abs(swing(initial, fast).timing));
  assert.ok(Math.abs(expected.pos.y + 1) < Math.abs(swing(initial, fast).pos.y + 1));
  const offSpeed = (s) => chooseSwing(s, low, () => 0.25).timing;
  assert.ok(offSpeed(state) < offSpeed({ ...state, strikes: 2 }));
  assert.ok(offSpeed(state) < offSpeed(initial));
});

test('CPU投手は同じ球の連投を避け、ボール球を追う相手を誘う。3ボール時は四球回避優先', () => {
  const state = start();
  const event = {
    pitcher: getPitcher(state).id, pitch: { ...fast, loc: { x: 0, y: -2, inZone: false } },
    outcome: 'strike', swing: true,
  };
  const aggressive = { ...state, log: Array(4).fill(event) };
  const patient = { ...state, log: Array(4).fill({ ...event, swing: false, outcome: 'ball' }) };
  assert.equal(batteryReport(aggressive).chase, 4);
  assert.equal(batteryReport(patient).outside, 4);
  const sample = (s) => Array.from({ length: 100 }, (_, i) => choosePitch(s, () => (i + 0.5) / 100));
  const fastCount = (s) => sample(s).filter(p => p.type === 'fastball').length;
  const baitCount = (s) => sample(s).filter(p => p.offset).length;
  assert.ok(fastCount(aggressive) < fastCount(state));
  assert.ok(baitCount(aggressive) > baitCount(patient));
  assert.deepEqual(sample({ ...aggressive, balls: 3 }), sample({ ...patient, balls: 3 }));
});
