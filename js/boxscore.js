/** 試合中の記録だけで集計する。選手カードの通算成績やペナントの保存値は参照しない。 */
import { PITCH_TYPES } from './data.js';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const sides = ['away', 'home'];
const isHit = (e) => e.kind === 'hit' || e.kind === 'hr';
const isFree = (e) => ['walk', 'ibb', 'hbp'].includes(e.kind);
const ip = (outs) => [Math.floor(outs / 3), ['', '⅓', '⅔'][outs % 3]].join('');

/** 最終オーダーから交代を逆にたどり、代打・代走を交代前の選手と同じ打順に並べる。 */
function battingOrder(state, side) {
  const slots = state.teams[side].lineup.map(id => [id]);
  for (let i = state.log.length - 1; i >= 0; i--) {
    const e = state.log[i];
    if (e.kind !== 'sub' || e.side !== side) continue;
    const incoming = e.inIds || [e.inId], outgoing = e.outIds || [e.outId];
    incoming.forEach((id, j) => {
      const slot = slots.find(ids => ids[0] === id);
      if (slot && outgoing[j] && outgoing[j] !== id) slot.unshift(outgoing[j]);
    });
  }
  const played = new Set([...state.teams[side].lineup, ...state.removed[side]]);
  return slots.flatMap((ids, i) => ids.filter(id => played.has(id)).map(id => ({ id, order: i + 1 })));
}

export function teamLines(state, side) {
  const team = state.teams[side];
  const names = new Map(team.players.map(p => [p.id, p.name]));
  const batting = battingOrder(state, side).map(({ id, order }) => {
    const s = state.stats[id];
    return { id, order, name: names.get(id), values: [s.ab, s.h, s.hr, s.rbi, s.bb + s.hbp, s.so, s.sb] };
  });
  // 実際に対戦した順。打者に申告敬遠しただけの投手も 0 球で登板に含める。
  const pitching = new Map();
  for (const e of state.log) {
    if (!names.has(e.pitcher)) continue;
    const id = e.pitcher;
    if (!pitching.has(id)) {
      const s = state.stats[id];
      pitching.set(id, { id, name: names.get(id), values: [s.ip_outs, state.pitchesBy[id] || 0, 0, 0, s.k, 0, s.er] });
    }
    const { values } = pitching.get(id);
    if (isHit(e)) values[2]++;
    if (e.kind === 'hr') values[3]++;
    if (isFree(e)) values[5]++;
  }
  return { batting, pitching: [...pitching.values()] };
}

const labels = {
  strikeout: '三振', walk: '四球', ibb: '申告敬遠', hbp: '死球', hr: '本塁打',
  out: '凡打', error: '失策', double_play: '併殺', sac_fly: '犠飛', sac_bunt: '犠打', fielders_choice: '野選',
};

function playName(e) {
  if (e.wildPitch) return e.wildPitch.kind === 'passed_ball' ? '捕逸' : '暴投';
  if (e.steal?.kind === 'caught_stealing') return e.kind === 'strikeout' ? '三振・盗塁死' : '盗塁死';
  if (e.steal?.kind === 'steal') return e.kind === 'strikeout' ? '三振・盗塁成功' : '盗塁成功';
  if (e.kind === 'hit') return ['', '単打', '二塁打', '三塁打'][e.bases];
  if (e.kind === 'strikeout') return e.buntFoulOut ? 'スリーバント失敗' : e.swing ? '空振り三振' : '見逃し三振';
  if (e.kind === 'hr' && e.runs === 4) return '満塁本塁打';
  return labels[e.kind];
}

/** 最終得点から逆算すると、シナリオ開始時点のスコアも自然に反映できる。 */
export function playHistory(state, box) {
  const score = [...box.R], plays = [];
  for (let i = state.log.length - 1; i >= 0; i--) {
    const e = state.log[i];
    if (!e.batter) continue;
    const label = playName(e);
    if (!label) continue;
    const side = e.half === 'top' ? 0 : 1;
    const lead = score[side] - score[1 - side];
    let tag = '';
    if (e.runs) {
      if (side === 1 && e.inning >= state.innings && lead > 0) tag = 'サヨナラ';
      else if (lead === 0) tag = '同点';
      else if (lead > 0 && lead < e.runs) tag = '逆転';
      else if (lead === e.runs) tag = score[1 - side] ? '勝ち越し' : '先制';
    }
    plays.push({ e, label, tag, score: [...score] });
    score[side] -= e.runs;
  }
  return plays.reverse();
}

function teamTable(state, box, side, mode) {
  const team = state.teams[side];
  const bat = mode === 'batting';
  const headers = bat ? ['打者', '打数', '安打', '本塁打', '打点', '四死球', '三振', '盗塁']
    : ['投手', '投球回', '球数', '被安打', '被本塁打', '奪三振', '四死球', '自責点'];
  const rows = teamLines(state, side)[mode];
  const total = Array(headers.length - 1).fill(0);
  const cells = (values) => values.map((v, i) =>
    `<td${v && (bat ? i === 1 || i === 3 : i === 4) ? ' class="bk-key"' : ''}>${!bat && i === 0 ? ip(v) : v}</td>`).join('');
  const decision = id => state.scenario ? '' : id === box.pitchers.win?.id ? '勝' : id === box.pitchers.lose?.id ? '敗' : id === box.pitchers.save?.id ? 'S' : '';
  const body = rows.map(({ id, order, name, values }, i) => {
    values.forEach((v, col) => total[col] += v);
    const marker = bat ? (order === rows[i - 1]?.order ? '↳' : order) : decision(id);
    return `<tr><th scope="row"><span>${marker}</span>${esc(name)}</th>${cells(values)}</tr>`;
  }).join('');
  return `<table>
    <caption><span style="background:${esc(team.color)}"></span>${esc(team.name)}<small>${side === 'away' ? '先攻' : '後攻'}</small></caption>
    <thead><tr>${headers.map(h => `<th scope="col">${h}</th>`).join('')}</tr></thead>
    <tbody>${body || '<tr><td colspan="8">登板なし</td></tr>'}</tbody>
    <tfoot><tr><th scope="row">合計</th>${cells(total)}</tr></tfoot>
  </table>`;
}

function timeline(state, box, scoringOnly) {
  const names = new Map(sides.flatMap(side => state.teams[side].players.map(p => [p.id, p.name])));
  const list = playHistory(state, box).filter(({ e }) => !scoringOnly || e.runs);
  if (!list.length) return `<p class="bk-empty">${scoringOnly ? '得点はありません' : '打席の記録はありません'}</p>`;
  return `<ol class="bk-timeline">${list.map(({ e, label, tag, score }) => {
    const pitch = PITCH_TYPES[e.pitch?.type]?.name || '';
    const speed = Number.isFinite(e.pitch?.kmh) ? ` ${Math.round(e.pitch.kmh)} km/h` : '';
    const runner = ['steal', 'caught_stealing'].includes(e.steal?.kind) ? names.get(e.steal.runnerId) : null;
    return `<li class="${e.runs ? 'bk-score' : ''}">
      <span>${e.inning}回${e.half === 'top' ? '表' : '裏'}</span>
      <span>${esc(names.get(e.batter))}<small>${runner ? '走者 ' + esc(runner) : '対 ' + esc(names.get(e.pitcher))}</small></span>
      <span>${tag ? `<b>${tag}</b>` : ''}${label}${e.runs ? ` ＋${e.runs}点` : ''}<small>${esc(pitch)}${speed}</small></span>
      <strong>${score.join(' - ')}</strong>
    </li>`;
  }).join('')}</ol>`;
}

export function bindBoxScore(host, state, box) {
  const result = host.querySelector('.result');
  const open = result.querySelector('[data-act="book"]');
  open.onclick = () => {
    const book = document.createElement('section');
    book.className = 'match-book';
    book.setAttribute('aria-label', '試合記録');
    book.innerHTML = `<div class="bk-head">
      <button type="button" data-close>‹ 結果へ</button>
      <div>${esc(state.teams.away.short)} <strong>${box.R.join(' − ')}</strong> ${esc(state.teams.home.short)}</div>
      <span>${state.scenario ? '開始場面以降の記録' : '試合記録'}</span>
    </div>
    <div class="bk-tabs" role="group" aria-label="表示する記録">
      <button type="button" data-mode="batting">打撃成績</button>
      <button type="button" data-mode="pitching">投手成績</button>
      <button type="button" data-mode="scores">得点経過</button>
      <button type="button" data-mode="plays">全打席</button>
    </div>
    <div class="bk-body" tabindex="0" data-scroll></div>`;
    const body = book.querySelector('.bk-body');
    const buttons = [...book.querySelectorAll('[data-mode]')];
    const show = button => {
      const mode = button.dataset.mode;
      for (const b of buttons) b.setAttribute('aria-pressed', String(b === button));
      body.setAttribute('aria-label', button.textContent);
      body.innerHTML = mode === 'scores' || mode === 'plays'
        ? timeline(state, box, mode === 'scores')
        : `<div class="bk-tables">${sides.map(side => teamTable(state, box, side, mode)).join('')}</div>`;
      body.scrollTop = 0;
      button.focus({ preventScroll: true });
    };
    const close = () => {
      book.remove();
      result.hidden = false;
      open.focus({ preventScroll: true });
    };
    book.querySelector('[data-close]').onclick = close;
    buttons.forEach(button => button.onclick = () => show(button));
    // 入力はこの画面で完結させ、試合結果の Enter（再戦）に渡さない。
    book.onkeydown = e => {
      e.stopPropagation();
      if (e.key === 'Escape') close();
      if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
        const i = buttons.findIndex(b => b.getAttribute('aria-pressed') === 'true');
        show(buttons[(i + (e.key === 'ArrowLeft' ? -1 : 1) + buttons.length) % buttons.length]);
      }
    };
    result.hidden = true;
    host.appendChild(book);
    show(buttons[0]);
  };
}
