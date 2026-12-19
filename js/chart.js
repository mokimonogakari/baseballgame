import { battingSideOf, getBatter, getPitcher } from './engine.js';
import { PITCH_TYPES } from './data.js';

const inning = e => e.inning ? `${e.inning}回${e.half === 'top' ? '表' : '裏'}` : '';
const typeName = e => PITCH_TYPES[e.pitch.type]?.name ?? '不明';
const rolling = ['ball', 'strike', 'foul'];

export function pitchResult(e) {
  switch (e.kind) {
    case 'strike': return e.swing ? '空振り' : '見逃し';
    case 'strikeout': return e.buntFoulOut ? 'バント三振' : e.swing ? '空振り三振' : '見逃し三振';
    case 'hit': return ['安打', '二塁打', '三塁打'][e.bases - 1] || '安打';
    case 'out': return e.outcome === 'groundout' ? 'ゴロ' : 'フライ';
    default: return ({
      ball: 'ボール', walk: '四球', hbp: '死球', foul: 'ファウル', hr: '本塁打',
      double_play: '併殺', sac_fly: '犠飛', sac_bunt: '犠打', fielders_choice: '野選', error: '失策',
    })[e.kind] || '—';
  }
}

// Each list is newest matchup first. A pitching change does not end a plate appearance.
export function chartGroups(state) {
  const pitchers = new Map();
  const plates = [];
  let plate;
  for (const e of state.log) {
    if (e.kind === 'ibb') plate = null;
    if (!e.pitch?.loc || e.kind === 'inplay') continue;
    const { balls, strikes } = e.pitch.count || {};
    if (!plate || (balls === 0 && strikes === 0) || inning(plate[0]) !== inning(e)) {
      plate = [];
      plates.push(plate);
    }
    plate.push(e);
    if (!rolling.includes(e.kind)) plate = null;
    if (!pitchers.has(e.pitcher)) pitchers.set(e.pitcher, []);
    pitchers.get(e.pitcher).push(e);
  }

  const players = new Map(Object.values(state.teams).flatMap(t => t.players.map(p => [p.id, p.name])));
  const name = id => players.get(id) || '—';
  const pid = getPitcher(state).id;
  if (!(state.balls || state.strikes) || !plate || inning(plate[0]) !== inning(state)) {
    plate = [];
    plates.push(plate);
  }
  return {
    name,
    plates: plates.reverse().map((events, i) => {
      const label = i === 0 ? '現在　' + name(getBatter(state).id)
        : `${inning(events[0])}　${name(events.at(-1).batter)}　${pitchResult(events.at(-1))}`;
      return { label, events };
    }),
    pitchers: [pid, ...[...pitchers.keys()].reverse().filter(id => id !== pid)].map(id => ({
      label: (id === pid ? '登板中　' : '') + name(id), events: pitchers.get(id) || [],
    })),
  };
}

export function tendency(events) {
  if (!events.length) return '投球後に、コースと球種の傾向を表示します。';
  const recent = events.slice(-8);
  const counts = new Map();
  let high = 0, low = 0, outside = 0, chased = 0;
  for (const e of recent) {
    counts.set(typeName(e), (counts.get(typeName(e)) || 0) + 1);
    const { x, y } = e.pitch.loc;
    if (y > .5) low++;
    if (y < -.5) high++;
    if (Math.abs(x) > 1.5 || Math.abs(y) > 1.5) {
      outside++;
      if (e.swing) chased++;
    }
  }
  const max = Math.max(...counts.values());
  const types = [...counts].filter(([, n]) => n === max);
  const mix = types.length === 1 ? `${types[0][0]} ${max}球` : `球種 ${counts.size}種類`;
  const chase = outside ? `　ボール球スイング ${chased}/${outside}` : '';
  return `直近${recent.length}球　${mix}　高め ${high}球・低め ${low}球${chase}`;
}

export function openChart(host, state, onClose, guess = null) {
  const groups = chartGroups(state);
  const dialog = document.createElement('dialog');
  dialog.className = 'pc-dialog';
  dialog.setAttribute('aria-label', '配球分析');
  dialog.setAttribute('data-scroll', '');
  dialog.innerHTML = `
    <header><h2>配球分析</h2><button type="button" class="pc-close" autofocus>試合に戻る ×</button></header>
    <div class="pc-picker">
      <button type="button" data-mode="plates">打席別</button>
      <button type="button" data-mode="pitchers">投手別</button>
      <select aria-label="対象を選択"></select>
    </div>
    <div class="pc-content">
      <section class="pc-left">
        <div class="pc-zone" aria-hidden="true">
          <svg viewBox="0 0 300 300" fill="none">
            <rect x="60" y="60" width="180" height="180" fill="#17385b" stroke="#f2faff" stroke-width="2"/>
            <path d="M120 60V240M180 60V240M60 120H240M60 180H240" stroke="#98bfdd" stroke-dasharray="4 4"/>
            <path d="M118 268H182V278L150 291L118 278Z" fill="#93afc8"/>
          </svg>
          <div class="pc-marks"></div>
        </div>
        <div class="pc-caption">
          <span>打者視点　<b>● 選択中</b></span>
          <strong aria-live="polite"></strong>
          <span class="pc-location"></span>
        </div>
      </section>
      <section class="pc-right">
        <div class="pc-columns"><span>球目</span><span>B-S</span><span>球種</span><span>km/h</span><span>結果</span></div>
        <div class="pc-list" data-scroll></div>
      </section>
    </div>
    <footer></footer>
    ${battingSideOf(state) === state.userSide ? `
    <section class="pc-guess">
      <div><b>次の1球だけ狙い球を指定</b><small>的中でタイミングが合わせやすく、外すとシビアに</small></div>
      <div class="pc-choices">
        <button type="button" data-guess="fast">直球待ち</button>
        <button type="button" data-guess="break">変化球待ち</button>
        <button type="button" data-guess="">指定なし</button>
      </div>
    </section>` : ''}`;
  const $ = selector => dialog.querySelector(selector);
  const options = $('select');
  const list = $('.pc-list');
  const marks = $('.pc-marks');
  let mode;
  let closed = false;
  function close() {
    if (closed) return;
    closed = true;
    dialog.close();
    dialog.remove();
    onClose?.(guess);
  }

  function render() {
    const { events } = groups[mode][options.selectedIndex];
    $('footer').textContent = tendency(events);
    list.replaceChildren();
    marks.replaceChildren();
    $('.pc-caption strong').textContent = '';
    $('.pc-location').textContent = '';
    if (!events.length) {
      list.innerHTML = '<p>まだ投球がありません。<br>別の打席や投手も選べます。</p>';
      return;
    }
    const dots = [];
    let active;
    function select(i, btn) {
      active?.setAttribute('aria-pressed', 'false');
      active = btn;
      active.setAttribute('aria-pressed', 'true');
      marks.append(dots[i]); // Draw selected pitch on top of overlapping pitches.
      const e = events[i];
      $('.pc-caption strong').textContent = `${inning(e)}　${groups.name(e.pitcher)} 対 ${groups.name(e.batter)}`;
      const { x, y } = e.pitch.loc;
      const side = x < -.5 ? '左' : x > .5 ? '右' : '中央';
      const height = y < -.5 ? '高め' : y > .5 ? '低め' : '中段';
      $('.pc-location').textContent = `${i + 1}球目　${side}・${height}　${Math.max(Math.abs(x), Math.abs(y)) > 1.5 ? 'ゾーン外' : 'ゾーン内'}`;
    }
    events.forEach((e, i) => {
      const { count, loc, kmh } = e.pitch;
      const dot = document.createElement('i');
      const position = v => Math.min(95, Math.max(5, 50 + 20 * v)) + '%';
      dot.style.left = position(loc.x);
      dot.style.top = position(loc.y);
      dot.textContent = i + 1;
      marks.append(dot);
      dots.push(dot);

      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'pc-columns';
      btn.setAttribute('aria-pressed', 'false');
      const values = [i + 1, count ? `${count.balls}-${count.strikes}` : '—', typeName(e),
        Number.isFinite(kmh) ? Math.round(kmh) : '—', pitchResult(e)];
      for (const value of values) {
        const span = document.createElement('span');
        span.textContent = value;
        btn.append(span);
      }
      btn.onclick = () => select(i, btn);
      list.prepend(btn);
      if (i === events.length - 1) select(i, btn);
    });
    list.scrollTop = 0;
  }

  const tabs = [...dialog.querySelectorAll('[data-mode]')];
  function setMode(value) {
    mode = value;
    for (const tab of tabs) tab.setAttribute('aria-pressed', String(tab.dataset.mode === mode));
    options.replaceChildren(...groups[mode].map(g => new Option(`${g.label}（${g.events.length}球）`)));
    render();
  }
  for (const tab of tabs) tab.onclick = () => setMode(tab.dataset.mode);
  options.onchange = render;
  for (const btn of dialog.querySelectorAll('[data-guess]')) {
    const value = btn.dataset.guess || null;
    btn.setAttribute('aria-pressed', String(value === guess));
    btn.onclick = () => { guess = value; close(); };
  }
  $('.pc-close').onclick = close;
  dialog.oncancel = e => { e.preventDefault(); close(); };
  dialog.onpointerdown = e => e.stopPropagation();
  dialog.onkeydown = e => {
    if (e.key === 'Enter' || e.key === ' ') e.stopPropagation();
  };
  setMode(groups.plates[0].events.length ? 'plates' : 'pitchers');
  host.append(dialog);
  dialog.showModal();
  return close;
}
