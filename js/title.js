import { seasonSummary } from './season-model.js';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const isTouch = () => document.body.classList.contains('touch');

/** 設定から「いまのルール」チップ用の文言を作る */
export function modeChips(s = {}) {
  const ba = s.battingAssist;
  const baName = ba === 0 ? 'なし' : ba === 1 ? 'よわめ' : ba === 2 ? 'つよめ' : ba === 3 ? 'さいだい' : (isTouch() ? 'つよめ' : 'なし');
  const pit = s.pitchMode === 'cpu' ? 'CPU' : '自分';
  const fld = s.fieldMode === 'manual' ? '自分' : s.fieldMode === 'auto' ? 'オート' : 'アシスト';
  return [
    ['打撃アシスト', baName], ['投球', pit], ['守備', fld], [`${s.innings || 3}回制`, ''],
  ];
}

/* ---------- あそびかたガイド ---------- */
const ILLU = {
  move: `<svg viewBox="0 0 120 90" aria-hidden="true"><rect x="30" y="8" width="60" height="74" rx="6" fill="#fff" stroke="#1C2B4B" stroke-width="4"/><path d="M50 8v74M70 8v74M30 33v24M90 33v24M30 33h60M30 57h60" stroke="#B8C4DB" stroke-width="2" fill="none"/><circle cx="76" cy="46" r="13" fill="none" stroke="#E5484D" stroke-width="5"/><path d="M76 46l16 14" stroke="#1C2B4B" stroke-width="5" stroke-linecap="round"/></svg>`,
  swing: `<svg viewBox="0 0 120 90" aria-hidden="true"><circle cx="30" cy="30" r="10" fill="#fff" stroke="#1C2B4B" stroke-width="4"/><path d="M42 36l16 8" stroke="#FFD54A" stroke-width="5" stroke-dasharray="3 8" stroke-linecap="round"/><path d="M70 74L100 20" stroke="#C9955F" stroke-width="10" stroke-linecap="round"/><path d="M70 74L100 20" stroke="#1C2B4B" stroke-width="3" stroke-linecap="round" opacity=".4"/><path d="M80 14q16 4 22 22" fill="none" stroke="#E5484D" stroke-width="5" stroke-linecap="round"/></svg>`,
  throw: `<svg viewBox="0 0 120 90" aria-hidden="true"><path d="M60 14l34 30-34 30-34-30z" fill="#C9955F" stroke="#1C2B4B" stroke-width="4"/><g fill="#fff" stroke="#1C2B4B" stroke-width="3"><rect x="52" y="6" width="16" height="16" transform="rotate(45 60 14)"/><rect x="86" y="36" width="16" height="16" transform="rotate(45 94 44)"/><rect x="18" y="36" width="16" height="16" transform="rotate(45 26 44)"/><rect x="52" y="66" width="16" height="16" transform="rotate(45 60 74)"/></g><path d="M60 70Q92 50 92 50" fill="none" stroke="#E5484D" stroke-width="5" stroke-linecap="round" stroke-dasharray="2 9"/></svg>`,
};
function stepsFor(kind) {
  if (kind === 'touch') {
    return [
      { n: '①', t: 'カーソルを動かして', d: '画面をなぞるとミートカーソルが動くよ。十字キーでもOK', i: ILLU.move },
      { n: '②', t: 'タイミングよく打つ', d: 'ボールが来たらゾーンをタップ！「ミート・強振・バント」を選べる', i: ILLU.swing },
      { n: '③', t: '投げる・守る', d: '投球は狙ってタップ。守備はとったあと、投げる塁をタップ', i: ILLU.throw },
    ];
  }
  return [
    { n: '①', t: 'カーソルを動かして', d: '矢印キーでミートカーソルを動かす（Vで中央へ）', i: ILLU.move },
    { n: '②', t: 'タイミングよく打つ', d: 'Z：ミート　X：強振　C：バント　Enter：見送り', i: ILLU.swing },
    { n: '③', t: '投げる・守る', d: '投球：矢印でコース→Z。守備：矢印で動いてZでキャッチ、矢印＋Zで送球', i: ILLU.throw },
  ];
}

let openOverlay = null;
export function isGuideOpen() { return !!openOverlay; }
export function closeGuide() {
  if (!openOverlay) return;
  const o = openOverlay;
  openOverlay = null;
  o.remove();
  try { document.activeElement?.blur?.(); } catch (e) { /* ignore */ }
}

export function openGuide(host, { first = false, start } = {}) {
  closeGuide();
  let kind = isTouch() ? 'touch' : 'key';
  const ov = document.createElement('div');
  ov.className = 'guide-ov';
  ov.setAttribute('role', 'dialog');
  ov.setAttribute('aria-modal', 'true');
  ov.setAttribute('aria-label', 'あそびかた');
  ov.__prevFocus = document.activeElement;
  const draw = () => {
    ov.innerHTML = `<div class="gd-card">
      <div class="gd-head"><h2>あそびかた</h2>
        <div class="gd-tabs" role="tablist">
          <button type="button" class="gd-tab${kind === 'key' ? ' on' : ''}" data-kind="key">キーボード</button>
          <button type="button" class="gd-tab${kind === 'touch' ? ' on' : ''}" data-kind="touch">タッチ</button>
        </div></div>
      <div class="gd-steps">${stepsFor(kind).map((s) => `<div class="gd-step"><div class="gd-num">${s.n}</div><div class="gd-ill">${s.i}</div><h3>${esc(s.t)}</h3><p>${esc(s.d)}</p></div>`).join('')}</div>
      <button type="button" class="gd-close" data-act="close">${first ? 'わかった！ はじめよう ▶' : 'とじる'}</button>
      <p class="gd-note">投球中に「配球」（P）で予約。次の１球を予想して、当たると打ちやすくなるよ！</p>
    </div>`;
    ov.querySelectorAll('.gd-tab').forEach((b) => (b.onclick = () => { kind = b.dataset.kind; draw(); ov.querySelector(`.gd-tab.on`)?.focus(); }));
    ov.querySelector('[data-act="close"]').onclick = () => {
      try { localStorage.setItem('dokidoki.guideSeen', '1'); } catch {}
      closeGuide();
      start?.();
    };
  };
  draw();
  ov.addEventListener('click', (e) => { if (e.target === ov) closeGuide(); });
  host.appendChild(ov);
  openOverlay = ov;
  ov.querySelector('[data-act="close"]').focus({ preventScroll: true });
}

/* ---------- タイトル ---------- */
/** ペナントの入口（進行中なら「つづきから」と成績） */
function pennantButton() {
  let sum = null;
  try { sum = seasonSummary(); } catch (e) { sum = null; }
  if (!sum) return '<button type="button" class="md-season" data-act="season"><b>ペナント</b><small>シーズンを戦う</small></button>';
  const rec = `${sum.w}勝${sum.l}敗${sum.t ? `${sum.t}分` : ''}`;
  return `<button type="button" class="md-season cont" data-act="season" aria-label="ペナント つづきから ${esc(sum.team.name)} ${rec}">
    <b>ペナント</b><small>${sum.done ? 'シーズン終了' : `つづき ${sum.played}/${sum.length}`}</small><small class="rec"><span class="mchip-s" style="--c:${esc(sum.team.color)}">${esc(sum.team.short)}</span>${rec}</small></button>`;
}
export function renderTitle(el, ctx) {
  openOverlay = null;
  const { user, opp } = ctx.matchup();
  const chip = (t) => `<span class="mchip" style="--c:${esc(t.color)}">${esc(t.short)}</span>`;
  const innings = ctx.settings.innings;
  el.innerHTML = `<div class="matchday">
    <div class="md-logo"><h1><span>ドキドキ</span><b>ベースボール</b></h1></div>
    <div class="md-controls">
      <button class="md-teams" data-act="team">
        ${chip(user)}<b>${esc(user.name)}</b><i>VS</i>${chip(opp)}<b>${esc(opp.name)}</b><span>変更 ›</span>
      </button>
      <button class="md-play" data-act="game"><svg viewBox="0 0 48 48" aria-hidden="true"><circle cx="24" cy="24" r="22" fill="white" stroke="#633822" stroke-width="3"/><path d="M11 7q20 16 0 34M37 7Q17 23 37 41" stroke="#ff5448" fill="none" stroke-width="4" stroke-dasharray="2 2"/></svg>試合をはじめる<small>${innings}回制</small><i>▶</i></button>
      <div class="md-options">
        ${pennantButton()}
        <button data-act="clutch"><b>９回裏チャレンジ</b><small>勝負の３場面</small></button>
        <button data-act="challenge"><b>10球チャレンジ</b><small>打撃でスコア勝負</small></button>
        <button data-act="teamedit"><b>チームを作る</b><small>オリジナル選手</small></button>
      </div>
      <div class="md-tools">
        <button data-act="team">選手名鑑</button>
        <button data-act="guide">あそびかた</button>
        <button data-act="settings">設定</button>
      </div>
    </div>
    <div class="md-credit">球審ボイス　VOICEVOX:青山龍星</div>
  </div>`;
  el.querySelectorAll('[data-act]').forEach(button => {
    const act = button.dataset.act;
    button.onclick = () => {
      if (act === 'guide') openGuide(el);
      else if (act === 'challenge') ctx.openChallenge();
      else if (act === 'game' && !hasPlayed()) openGuide(el, {first:true, start:()=>ctx.go('pregame')});
      else ctx.go(act === 'game' ? 'pregame' : act);
    };
  });
}

function hasPlayed(){
  try { return localStorage.getItem('dokidoki.guideSeen') === '1'; } catch { return true; }
}
