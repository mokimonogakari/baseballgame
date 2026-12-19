import { test } from 'node:test';
import assert from 'node:assert/strict';
import { TEAMS } from '../js/data.js';
import { createGame, simulateGame, boxScore, pinchHit, pinchRun, intentionalWalk, changePitcher } from '../js/engine.js';
import { teamLines, playHistory } from '../js/boxscore.js';

const [away, home] = TEAMS;
const sum = (lines, i) => lines.reduce((n, line) => n + line.values[i], 0);

test('代打、申告敬遠、代走、投手交代を打順と登板順に反映する', () => {
  let s = createGame(home, away);
  s = pinchHit(s, 'away', away.bench[0]);
  s = intentionalWalk(s).state;
  s = pinchRun(s, 'away', 0, away.bench[1]);
  s = changePitcher(s, 'home', home.pitchers[2]);
  s = intentionalWalk(s).state;
  const { batting } = teamLines(s, 'away');
  assert.deepEqual(batting.filter(p => p.order === 1).map(p => p.id), [away.lineup[0], away.bench[0], away.bench[1]]);
  assert.equal(sum(batting, 0), 0);
  assert.equal(sum(batting, 4), 2);
  const { pitching } = teamLines(s, 'home');
  assert.deepEqual(pitching.map(p => p.id), [home.pitchers[0], home.pitchers[2]]);
  assert.equal(sum(pitching, 1), 0);
  assert.equal(sum(pitching, 5), 2);
  assert.deepEqual(playHistory(s, boxScore(s)).map(p => p.label), ['申告敬遠', '申告敬遠']);
});

test('途中開始でも試合開始前の得点を維持。暴投や本塁打を重複なく記録', () => {
  const s = createGame(home, away);
  s.score = { away: [3, 1], home: [2, 3] };
  s.log = [
    { inning: 8, half: 'top', kind: 'ball', batter: 'a', runs: 1, wildPitch: { kind: 'wild_pitch', runs: 1 } },
    { inning: 8, half: 'top', kind: 'strikeout', batter: 'a', runs: 0 },
    { inning: 9, half: 'bottom', kind: 'hr', batter: 'b', runs: 3 },
  ];
  const box = boxScore(s);
  const plays = playHistory(s, box);
  assert.deepEqual(plays.map(p => p.score), [[4, 2], [4, 2], [4, 5]]);
  assert.deepEqual(plays.map(p => p.tag), ['', '', 'サヨナラ']);
  assert.equal(plays[0].label, '暴投');
  assert.deepEqual(box.R, [4, 5]);
});

test('実試合のチーム安打と相手の被安打、四死球、奪三振、球数、得点経過が一致する', () => {
  let seed = 230;
  const rng = () => ((seed = Math.imul(seed, 1664525) + 1013904223 >>> 0) / 4294967296);
  for (let i = 0; i < 4; i++) {
    const s = simulateGame(TEAMS[i], TEAMS[(i + 1) % 4], rng);
    const box = boxScore(s);
    const log = playHistory(s, box);
    for (const side of ['away', 'home']) {
      const opponent = side === 'away' ? 'home' : 'away';
      const { batting } = teamLines(s, side);
      const { pitching } = teamLines(s, opponent);
      assert.equal(new Set(batting.map(p => p.id)).size, batting.length);
      assert.equal(sum(batting, 1), s.hits[side]);
      assert.equal(sum(batting, 1), sum(pitching, 2));
      assert.equal(sum(batting, 2), sum(pitching, 3));
      assert.equal(sum(batting, 4), sum(pitching, 5));
      assert.equal(sum(batting, 5), sum(pitching, 4));
      assert.equal(sum(pitching, 1), s.pitchCount[opponent]);
      const half = side === 'away' ? 'top' : 'bottom';
      const byInning = s.score[side].map(() => 0);
      for (const { e } of log) if (e.half === half) byInning[e.inning - 1] += e.runs;
      assert.deepEqual(byInning, s.score[side]);
    }
  }
});
