import { PITCH_TYPES } from './data.js';

// All scenes begin in the bottom of the ninth. Runners are slots preceding the cleanup hitter.
export const SCENES = [
  { id:'walkoff', title:'サヨナラの一打', home:true, outs:1, bases:[0,0,3], lead:0, situation:'同点・一死三塁', cheer:'外野までぽーんと運ぶワン' },
  { id:'rally', title:'満塁大逆転', home:true, outs:2, bases:[3,2,1], lead:2, situation:'２点ビハインド・二死満塁', cheer:'ここ一番！しんこきゅう！' },
  { id:'save', title:'守りぬけ、１点差', home:false, outs:1, bases:[3,0,2], lead:1, situation:'１点リード・一死一三塁', cheer:'この１点、渡さないワン！' },
];

export function startScene(state, scene) {
  const { teams } = state;
  const away = Array(9).fill(0);
  away[8] = scene.lead;
  return {
    ...state, scenario: scene, inning:9, innings:9, maxInnings:12, half:'bottom',
    outs:scene.outs, bases:scene.bases.map(n => n ? teams.home.lineup[n-1] : null),
    batterIndex:{away:0,home:3}, score:{away,home:Array(9).fill(0)},
    decision:scene.lead ? {side:'away',win:teams.away.pitchers[0],lose:teams.home.pitchers[0]} : null,
  };
}

export function readFactor(guess, type) {
  if (!guess) return 1;
  return guess === (PITCH_TYPES[type]?.fastballFamily ? 'fast' : 'break') ? 1.28 : 0.78;
}

const recordKey = id => 'dokidoki.clutch.' + id;
export function cleared(id) {
  try { return localStorage.getItem(recordKey(id)) === '1'; } catch { return false; }
}
export function recordVictory(state, [away, home]) {
  if (!state.scenario || !state.over || !(state.userSide === 'home' ? home > away : away > home)) return;
  try { localStorage.setItem(recordKey(state.scenario.id), '1'); } catch { /* private mode */ }
}

export function showScenes(el,ctx) {
  el.innerHTML = `<div class="duel">
    <div class="duel-top"><button data-back>‹ もどる</button><h1>９回裏チャレンジ</h1></div>
    <p>勝てばクリア！　同点なら延長12回まで</p>
    <div class="duel-list">${SCENES.map(s => `<button data-scene="${s.id}">
      <span class="duel-tag">${s.home?'打撃':'投球'}${cleared(s.id)?'　★ クリア':''}</span>
      <span class="duel-diamond" aria-hidden="true">${s.bases.map(n=>`<i class="${n?'full':''}"></i>`).join('')}</span>
      <b>${s.title}</b><strong>${s.situation}</strong><small>${s.cheer}</small>
    </button>`).join('')}</div>
    <p>４番からスタート。投球は自分で操作！</p></div>`;
  el.querySelector('[data-back]').onclick=()=>ctx.go('title');
  const buttons = [...el.querySelectorAll('[data-scene]')];
  buttons.forEach((button,i)=>button.onclick=()=>ctx.go('game',{scenario:SCENES[i]}));
  buttons[0].focus({preventScroll:true});
  return {destroy(){},handleKey(key,e){
    if(key==='esc')ctx.go('title');
    const delta = {left:-1,up:-1,right:1,down:1}[key];
    if(delta){ e.preventDefault(); buttons[(buttons.indexOf(document.activeElement)+delta+buttons.length)%buttons.length].focus(); }
  }};
}
