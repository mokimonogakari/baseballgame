import test from 'node:test';
import assert from 'node:assert/strict';
import { TEAMS } from '../js/data.js';
import { createGame, pitchContact, resolveBattedBall, boxScore, lineupView, DEFAULT_POSITIONS, getBatter, resolvePitch } from '../js/engine.js';
import { startScene, SCENES, readFactor } from '../js/clutch.js';

function scene(i) {
  const start = SCENES[i];
  const state = createGame(TEAMS[0],TEAMS[1],{userSide:start.home?'home':'away'});
  return startScene(state,start);
}
const strike = {type:'fastball',zone:{x:1,y:1},loc:{x:0,y:0}};
function contact(s, type) {
  let seed = 45;
  const rng = () => (seed = seed*16807 % 2147483647) / 2147483647;
  for (let i=0;i<500;i++) {
    const r=pitchContact(s,strike,{mode:'meet',zone:strike.zone,timing:0},rng);
    if (r.ball?.type === type && !r.ball.isHomeRun && (type !== 'fly' || r.ball.distance>85)) return r;
  }
  assert.fail('Missing batted ball');
}
function play(r,pos,f) {
  const fielderId=lineupView(r.state,'away').find(p=>p.pos===pos).id;
  return resolveBattedBall(r.state,r.ball,{fielderId,error:false,...f},()=>.5);
}

test('９回裏は４番から。走者・打者の重複や架空の過去打席なし',()=>{
  for (const i of [0,1,2]) {
    const s=scene(i);
    assert.equal(s.half,'bottom');
    assert.equal(s.inning,9);
    assert.equal(s.log.length,0);
    const ids=[...s.bases.filter(Boolean),getBatter(s).id];
    assert.equal(new Set(ids).size,ids.length);
    assert.equal(ids.at(-1),s.teams.home.lineup[3]);
  }
});
test('同点の犠飛でサヨナラ、打数は増えない',()=>{
  const s=scene(0),r=contact(s,'fly');
  const {state,event}=play(r,'中',{caughtInAir:true,fieldedAt:r.ball.landing,fieldTime:r.ball.hangTime,throwTo:4});
  assert.equal(event.kind,'sac_fly');
  assert.equal(state.over,true);
  assert.deepEqual(boxScore(state).R,[0,1]);
  assert.equal(state.stats[getBatter(s).id].ab,0);
});
test('満塁での押し出しは同点で続行、逆転で終了',()=>{
  let s=scene(1);
  for (let n=1;n<=3;n++) {
    for(let i=0;i<4;i++) s=resolvePitch(s,{...strike,loc:{x:2.5,y:2.5}},null,()=>.5).state;
    assert.deepEqual(boxScore(s).R,[2,n]);
    assert.equal(s.over,n===3);
  }
});
test('１点リード、一死一三塁からの併殺なら得点なしで試合終了',()=>{
  const r=contact(scene(2),'grounder');
  const {state,event}=play(r,'遊',{caughtInAir:false,fieldedAt:DEFAULT_POSITIONS.遊,fieldTime:.6,throwTo:2,throwTime:.4});
  assert.equal(event.kind,'double_play');
  assert.equal(state.over,true);
  assert.deepEqual(boxScore(state).R,[1,0]);
});
test('狙い球の指定なしは通常、ツーシームは直球扱い',()=>{
  assert.equal(readFactor(null,'fastball'),1);
  assert.ok(readFactor('fast','twoseam')>1);
  assert.ok(readFactor('break','fastball')<1);
  assert.ok(readFactor('break','fork')>1);
});
