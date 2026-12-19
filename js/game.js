/**
 * 試合画面（ドキドキベースボール）
 * 描画・入力・投球アニメーションを担当。試合ロジックは engine.js に委譲する。
 *
 * export function createGameScreen(el, ctx)
 *   → { start(), handleKey(key), handleKeyUp(key), isCapturingEsc(), dragCursor(dx, dy), destroy(),
 *       タッチ用: touchInfo(), setSwingMode(mode), touchZoneDown(sx, sy), touchZoneTap(sx, sy, at), touchZoneCancel(), tapPitch(i, dir) }
 *   handleKey('swing') = タッチの「スイング」（選んだ打ち方で振る。打席以外では 'z' と同じ）
 *   key: 'up'|'down'|'left'|'right'|'z'|'x'|'enter'|'esc'
 *   ctx: { teams, userTeamId, go(name, payload), onGameOver(state),
 *          settings?: { innings:3|6|9, difficulty:'easy'|'normal'|'hard', sound:boolean },
 *          sound?: { play(name) }, music?: { duck(bool) } }
 *
 * 設定（ctx.settings。無ければ既定値）:
 *   pitchMode: 'manual'（既定: 球種ボタン → コース → 投げる＋タイミングリングの 2 度押し）| 'cpu'（CPU が自動で投げる。Z/タップで早送り）
 *   fieldMode: 'assist'（既定: 守備ビューで野手が自動で捕球、ユーザーは送球先だけ選ぶ）| 'manual'（守備ビューで野手を操作）
 *              | 'auto'（CPU 守備で即解決し、試合画面で打球の飛行と落下点を見せる）
 *              ユーザーの攻撃中は常に CPU 守備。見せ方は watchPlays で決める
 *   watchPlays: 'all'（既定: ユーザーの打球は毎回 CPU 守備ビューを早送りで見せる。タップ / Enter / S でスキップ）
 *              | 'big'（長打・走者が動くプレー・際どいプレーだけ守備ビュー。それ以外は試合画面で打球の飛行だけ）
 *              | 'off'（従来: 試合画面で打球の飛行と落下点だけ）
 *   fastForward: 'on'（既定: pitchMode 'cpu' かつ fieldMode 'auto' のとき、守備の半イニングを早送り画面 js/fastforward.js で見せる）| 'off'
 *   battingAssist: 0|1|2|3|null（null = 自動: タッチ端末 2、それ以外 1）。カーソル・タイミング幅の拡大、ロックオン、着弾点の早出し
 * 采配（選手交代）は js/subs.js のメニュー（ヘッダーの「さいはい」ボタン / 投球前の Esc）。
 */
import * as engine from './engine.js';
import { rank, RANK_COLORS, PITCH_TYPES } from './data.js';
import * as data from './data.js';
import { createFieldingView } from './fielding.js';
import { startScene, readFactor } from './clutch.js';
import { openChart } from './chart.js';
import { openSubsMenu } from './subs.js';
import { createCommentary } from './commentary.js';
import { stadiumSVG } from './stadium.js';
import { createFastForward } from './fastforward.js';

// ---- 試合形式（設定 pitchMode / fieldMode / battingAssist で切り替え。createGameScreen 内の manualPitching() など） ----
/**
 * 打撃アシスト（battingAssist 0〜3）。cursor: ミートカーソルの拡大率、timing: タイミング許容幅の倍率、
 * lock: ロックオン（リリース後にカーソルが投球の到達点へ寄る強さ。到達までに縮める割合）、ghost: 着弾点マーカーを最初から出す、
 * flight: 投球の到達時間の倍率（遅い球）
 */
const BAT_ASSIST = [
  { cursor: 1, timing: 1, lock: 0, ghost: false, flight: 1 },
  { cursor: 1.2, timing: 1.3, lock: 0.15, ghost: false, flight: 1 },
  { cursor: 1.7, timing: 2.2, lock: 0.9, ghost: true, flight: 1.2 },   // スマホの既定（つよめ）
  { cursor: 1.9, timing: 2.6, lock: 1.0, ghost: true, flight: 1.3 },   // さいだい
];
const LOCK_BREAKING_K = 0.6;        // 変化球はロックオンを弱める（ストレート系 1）
const DEBUG_PLAYS = typeof location !== 'undefined' && /[?&]dbg=1\b/.test(location.search); // 検証用: 守備ビューの判定を記録
const CPU_FIELD_SPEED = 1.5;        // ユーザー攻撃中の CPU 守備ビュー（watchPlays）の再生速度
const BIG_CLOSE_S = 0.3;            // watchPlays='big': 走者と送球の到達の差がこれ未満なら「際どい」として見せる
/*
 * 投球のタイミング判定（4 段階）。spread: 制球のばらつき倍率、kmh: 球速の加減、mistake: 失投率の加算（負 = 失投を引き直す確率）
 * 縮むリングが制球リング（目標）に重なった瞬間との差 |r−1|（r = 縮むリングの半径 / 目標の半径）で判定する。
 */
const GRADES = {
  best: { label: 'ベスト', tol: 0.13, spread: 0.5, kmh: 2, mistake: -0.5 },
  good: { label: 'グッド', tol: 0.34, spread: 0.75, kmh: 1, mistake: 0 },
  normal: { label: 'ふつう', tol: 0.75, spread: 1, kmh: 0, mistake: 0 },
  miss: { label: 'ミス', tol: Infinity, spread: 1.4, kmh: -3, mistake: 0.12 },
};
const GRADE_ORDER = ['best', 'good', 'normal', 'miss'];
/** 縮むリングの進み k（0..1）→ 判定。リング半径 r = WINDUP_R0 × (1−k)、目標 = 1 */
function gradeAt(k) {
  const d = Math.abs(WINDUP_R0 * (1 - k) - 1);
  return GRADE_ORDER.find((g) => d <= GRADES[g].tol) || 'miss';
}
const AUTO_PITCH_MS = 1400;         // 自動投球の間隔（守備中。Z/Enter/タップで早送り）
const USER_RELIEF_STAMINA = 25;     // ユーザー投手の自動交代（残りスタミナがこれ未満で救援を送る。CPU と同じ基準）
const AUTO_HINT = 'CPUが投げています（Z/タップで早送り）';

// ---- レイアウト定数（1280x720 ステージ座標） ----
const ZONE_LEFT = 520;
const ZONE_TOP = 404;
const CELL = 80;
const DRAG_GAIN = 1.4;              // タッチドラッグの移動倍率（指の移動 px → カーソル px）
const ZONE_CX = ZONE_LEFT + CELL * 1.5; // 640
const ZONE_CY = ZONE_TOP + CELL * 1.5;  // 524
const PITCHER_X = 640;
const PITCHER_Y = 300;
const BALL_HALF = 12;
// 難易度ごとの投球時間とタイミング許容幅（easy はゴースト表示あり）
const DIFFICULTY = {
  // ghost: 着弾点マーカー（at = 表示開始〔投球の進み 0..1〕, alpha = 濃さ）。easy は早く、hard は遅く薄く
  // flight: 投手の球速が分からない時の到達時間。speedK: 球速から求めた到達時間に掛ける倍率
  easy: { flight: 900, speedK: 1.35, timing: 400, ghost: { at: 0, alpha: 1 } },
  normal: { flight: 700, speedK: 1, timing: 300, ghost: { at: 0.35, alpha: 0.7 } },
  hard: { flight: 550, speedK: 0.82, timing: 220, ghost: { at: 0.62, alpha: 0.4 } },
};
// 球速 → 到達時間（engine.pitchFlightMs が無い時）: 145km/h で FLIGHT_BASE_MS、速いほど短く、遅い球（変化球）ほど長く
const FLIGHT_BASE_MS = 620;
const FLIGHT_REF_KMH = 145;
const FLIGHT_EXP = 1.3;
/** 球種ごとの球速の比率（ストレート = 1）。data.PITCH_TYPES[type].speed があればそちらを使う */
const PITCH_SPEED = { fastball: 1, twoseam: 0.97, cutter: 0.95, shoot: 0.93, splitter: 0.91, fork: 0.89, slider: 0.88, sinker: 0.88, changeup: 0.83, palm: 0.8, curve: 0.78 };
const WINDUP_PITCH_MS = 650;     // CPU 投手の投球モーション（毎回同じ長さ → 打者がタイミングを取れる）
const WINDUP_AUTO_MS = 420;      // ユーザーの守備中（CPU が代わりに投げる）の短いモーション
const HITSTOP_MS = 70;           // 真芯のヒットストップ
const HR_FX_MS = 3000;           // ホームラン演出（タップ/Z でスキップ）
const PITCH_INFO_MS = 1700;      // 「ストレート 148km/h」テロップ
const HIT_FLY_MS = 800;
const PLATE_X = 640;
const PLATE_Y = 610;
const TAKE_GRACE_MS = 150;
const RESULT_MS = 900;
const CHANGE_MS = 1200;
const GAMESET_MS = 1500;
const INNING_BOARD_MS = 1600;    // 攻守交代のイニング別スコアボード（Z/Enter/タップでスキップ）
const WALKOFF_MS = 3600;         // サヨナラの演出（Z/Enter/タップでスキップ）
const SKIP_MIN_MS = 220;         // 結果表示をスキップできるようになるまで（打った直後の連打で飛ばさない）
const REACT_DELAY_MS = 120;      // 結果 → 打者・投手のリアクション開始（結果スタンプと並行。RESULT_MS 内に収める）
// 球審のシグナル（クラス sig-*）を見せる時間。声（sound.js の VOICEVOX 音声）と同じ瞬間に出す
const UMP_MS = { strike: 650, k: 1150, foul: 850, hr: 1800, fair: 700, hbp: 1000, out: 950, safe: 950, play: 1000 };
const CPU_PITCH_DELAY_MS = 800;  // 打席の準備 → 投球モーション開始（モーション WINDUP_PITCH_MS が続く）
const BATTER_SCALE = 0.9;
const BATTER_LEFT_R = 396; // 右打者（三塁側 = 画面左）。transform-origin は左上
const BATTER_LEFT_L = 1280 - BATTER_LEFT_R; // 左打者（一塁側）= 鏡像（scaleX 負で左へ伸びる）
const BATTER_TOP = 404;
const SWING_MS = { meet: 350, power: 420 };
const SWING_CONTACT_MS = 90;   // スイング開始からバットがゾーンを横切るまで
const FIELD_OPEN_MS = 380;     // 打球音・火花のあと守備ビューを開くまで
const SUB_OVERLAY_MS = 1100;
const SUB_LABEL = { pitcher: 'ピッチャー交代', pinch_hit: '代打', pinch_run: '代走', defense: '守備交代' };

// ---- パワプロ風の操作 ----
// ミートカーソルの移動: 押し始めはゆっくり（微調整）→ 押し続けると加速（離したら即停止）
const CURSOR_V0 = 1.5;           // 押し始めの速度（セル/秒）
const CURSOR_VMAX = 6;           // 最高速度（セル/秒）
const CURSOR_HOLD_MS = 70;       // この間は V0 のまま
const CURSOR_RAMP_MS = 180;      // その後この時間で VMAX まで加速
const CURSOR_SPEED_K = [0.6, 0.8, 1, 1.2, 1.45]; // 設定「カーソル速度」1〜5 の倍率
const CURSOR_LIMIT = 2;          // ゾーン中心からの可動範囲（セル）
const AIM_SPEED = 3;             // 投球カーソルの移動速度（セル/秒）
const AIM_LIMIT = 2.4;           // 投球の狙いの可動範囲（ゾーン外へ大きく外せる）
const TAP_NUDGE = 0.1;           // 矢印を押した瞬間の移動量（セル）
const POWER_FLASH_MS = 450;      // 強振カーソルを見せる時間
const SHADOW_START_Y = 352;      // 投手の足元（影の出発点）
const SHADOW_END_Y = ZONE_TOP + CELL * 3 - 6; // 本塁付近の地面（ゾーン下端）
const ARROW_VEC = { up: [0, -1], down: [0, 1], left: [-1, 0], right: [1, 0] };
/** 球種パネル（パワプロ: ストレートを中心に ← ↙ ↓ ↘ → の 5 方向）。3×2 配置 */
const DIAL = ['←', '●', '→', '↙', '↓', '↘'];
/** 5 方向に無い矢印の寄せ先（↑ 系 = ストレート系は中央） */
const DIR_FOLD = { '↑': '●', '↖': '←', '↗': '→' };
const DIR_VEC = { '↖': [-1, -1], '↑': [0, -1], '↗': [1, -1], '←': [-1, 0], '●': [0, 0], '→': [1, 0], '↙': [-1, 1], '↓': [0, 1], '↘': [1, 1] };
const SKILL_COLORS = { gold: '#F2B705', blue: '#1E88E5', red: '#E5484D' };
const STEAL_KINDS = ['steal', 'caught_stealing'];
const WINDUP_MS = 800;           // 2度押し: 縮むリングが消えるまで
const WINDUP_R0 = 3.2;           // 縮むリングの初期半径（制球リング比）
const RELEASE_MS = 170;          // 2度目の押下 → リリースまでの間（判定を見せる）
const ZONE_TAP_PAD = 0.6;        // タップでスイング: ゾーンの外側の受付幅（セル）
const ZONE_TAP_PAD_ASSIST = 1.6; // 打撃アシスト 2 以上: ゾーンのまわりを広く受け付ける
const TAP_HOLD_MS = 350;         // ゾーンに指を置いている間、見送り判定を待つ上限
const SWING_MODES = ['meet', 'power', 'bunt'];

/** エンジン／データの任意エクスポート（未実装なら undefined） */
const opt = (name) => engine[name] ?? data[name];

const POS_NAMES = { 投: '投手', 捕: '捕手', 一: '一塁手', 二: '二塁手', 三: '三塁手', 遊: '遊撃手', 左: '左翼手', 中: '中堅手', 右: '右翼手', 指: '指名打者' };

/** 実況テキストから打球方向（ステージ x 座標）を推定 */
const DIR_X = [
  ['三遊間', 450], ['一二塁間', 830], ['左中間', 450], ['右中間', 830], ['レフト線', 200], ['ライト線', 1080],
  ['レフト', 300], ['ライト', 980], ['センター', 640], ['ショート', 520], ['セカンド', 760], ['サード', 390],
  ['ファースト', 890], ['ピッチャー', 640],
];
function hitDirX(text) {
  const t = String(text ?? '');
  for (const [k, x] of DIR_X) if (t.includes(k)) return x;
  return 360 + Math.random() * 560;
}

const REQUIRED = ['createGame', 'getBatter', 'getPitcher', 'pitchContact', 'resolveBattedBall', 'autoField', 'choosePitch', 'chooseSwing', 'isGameOver', 'lineupView', 'summary'];

/** HTML エスケープ */
function esc(v) {
  return String(v ?? '').replace(/[&<>"']/g, (c) => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
  ));
}
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
/** 変化量レベル 1–7 のバー */
function levelBars(level, cls = '') {
  const n = clamp(Math.round(Number(level) || 0), 0, 7);
  let h = '';
  for (let i = 1; i <= 7; i++) h += `<i${i <= n ? ' class="on"' : ''}></i>`;
  return `<span class="lv-bars ${cls}" aria-label="変化量${n}">${h}</span>`;
}

const CHIBI_HEAD = '<div class="chibi-head"><div class="chibi-cap"></div><div class="chibi-cap-button"></div><div class="chibi-brim"></div><div class="chibi-eye l"><i class="chibi-shine"></i></div><div class="chibi-eye r"><i class="chibi-shine"></i></div><div class="chibi-cheek l"></div><div class="chibi-cheek r"></div><div class="chibi-mouth"></div></div>';

function chibiHTML(extraClass, color, number, extra = '') {
  return `<div class="chibi ${extraClass}" style="--team:${esc(color)}">${CHIBI_HEAD}<div class="chibi-body">${esc(number)}</div><div class="chibi-legs"><i></i><i></i></div>${extra}</div>`;
}
/** 投手のちびキャラ（投球モーション用の腕 2 本: 投げる腕にボール、反対の腕にグラブ） */
const PITCHER_ARMS = '<i class="pt-arm pt-throw"><i class="pt-ball"></i></i><i class="pt-arm pt-glove"><i class="pt-mitt"></i></i>';

/*
 * 打者ちびキャラ（捕手視点）。右打者の向きで組み、左打者は .chibi-batter 自体を scaleX(-1)。
 * 右打者は本塁の左（三塁側）に立ち、胸は本塁（画面右）、左肩は投手（画面奥）、顔は投手へ向く
 * ＝ カメラからは背中（背番号）と後頭部が見える 3/4 後ろ姿。
 * 腕は 上腕 + 前腕 の 2 関節（肩・肘で回転）。手（グリップ）の位置とバットの向きをポーズとして与え、
 * 2 リンク IK で肘角を解く（肘は人間の向きにしか曲がらない: 屈曲側を固定、伸び切りでのみ切替）。
 * バットはグリップ（下の手）を支点に 3D 回転: rotateX(カメラ俯角) rotateY(φ: 水平方向) rotateZ(-ε: 仰角)。
 *   φ=0 本塁方向（画面右）/ 90 投手方向（奥）/ 180 三塁側（画面左）/ 270 捕手方向（手前）。
 * 座標は .bt-rig 内の px（128×176、肩幅などはちび体型）。
 */
const BT = {
  L1: 31, L2: 31,            // 上腕・前腕の長さ
  SHOULDER: 20,              // 肩の半幅
  GRIP: 13,                  // 下の手 → 上の手の距離（バット軸方向）
  TORSO_PIVOT: [62, 134],    // 胴の回転中心（腰）
  TILT_X: -20,               // カメラ俯角（バットの奥行きを少し上へ投影）
};
const BT_PARTS = ['legF', 'shoeF', 'legB', 'shoeB', 'armF', 'foreF', 'torso', 'numw', 'head', 'batw', 'bat', 'armB', 'foreB', 'handF', 'handB', 'trail'];

/* ポーズの制御点（t: ms）。G=下の手（グリップ）, phi/eps=バット, r=体の回転（0=構え〔胸は本塁〕, 1=胸が投手）,
   tilt=胴の傾き（後ろ肩が下がる = 正）, ff=前足の踏み込み[x,y], lift=前足の上げ, bk=後ろ膝の送り, heel=後ろかかと,
   fe=前腕の肘の屈曲側（+1: 構え〜インパクト, -1: フォロー）, bz=バットの奥行き（3=体の奥, 6=手前）,
   back=腕・手が胸の前（体の奥）に回ったか（0/1）, trail=強振の軌跡の不透明度,
   sw=ステップ値（fe/bz/back）を直前の区間のどこで切り替えるか（既定 0.5） */
const STANCE = { G: [106, 52], phi: 160, eps: 50, r: 0, tilt: 0, ff: [0, 0], lift: 0, bk: 0, heel: 0, fe: 1, bz: 3, back: 0, trail: 0 };
const pose = (t, o) => ({ ...STANCE, t, ...o });
const SWING_KEYS = {
  meet: [
    pose(0, {}),
    pose(28, { G: [106, 50], phi: 164, eps: 58, r: -0.06, ff: [-2, -2], lift: 6 }),                       // ① 溜め: 前足を上げ、手は後ろに残す
    pose(58, { sw: 0.85, G: [102, 88], phi: 262, eps: 30, r: 0.45, tilt: 5, ff: [-5, -3], lift: 0, bk: 6, bz: 6 }), // ② 腰→肩の回転、手はトップから下へ、後ろ肘を腰へ
    pose(90, { G: [98, 104], phi: 368, eps: 2, r: 0.8, tilt: 6, ff: [-5, -3], bk: 12, heel: 14, bz: 3 }), // ③ インパクト: レベルに振り抜く
    pose(125, { G: [106, 94], phi: 438, eps: -14, r: 1.05, tilt: 3, ff: [-5, -3], bk: 15, heel: 22, fe: -1, back: 1 }), // 腕が伸び切る
    pose(165, { G: [66, 66], phi: 512, eps: 20, r: 1.14, tilt: 0, ff: [-5, -3], bk: 16, heel: 26, fe: -1, back: 1 }),  // ④ リストを返す
    pose(215, { G: [33, 60], phi: 588, eps: 28, r: 1.18, tilt: -2, ff: [-5, -3], bk: 16, heel: 28, fe: -1, back: 1, bz: 6 }), // 前肩の上へフィニッシュ
    pose(250, { G: [34, 62], phi: 590, eps: 30, r: 1.16, tilt: -2, ff: [-5, -3], bk: 15, heel: 26, fe: -1, back: 1, bz: 6 }),
    pose(300, { G: [64, 50], phi: 560, eps: 30, r: 0.5, ff: [-2, -1], bk: 5, heel: 8, fe: -1, back: 1, bz: 3 }), // 頭の後ろを通って戻す
    pose(350, { phi: 520 }),                                                                              // ⑤ 構えに戻る
  ],
  power: [
    pose(0, {}),
    pose(34, { G: [107, 49], phi: 166, eps: 62, r: -0.12, ff: [-3, -3], lift: 9 }),
    pose(62, { sw: 0.85, G: [103, 88], phi: 260, eps: 30, r: 0.45, tilt: 6, ff: [-9, -5], lift: 0, bk: 8, bz: 6 }),
    pose(90, { G: [98, 106], phi: 368, eps: 1, r: 0.85, tilt: 8, ff: [-9, -5], bk: 15, heel: 18, bz: 3, trail: 0.85 }),
    pose(130, { G: [108, 94], phi: 448, eps: -14, r: 1.12, tilt: 4, ff: [-9, -5], bk: 18, heel: 26, fe: -1, back: 1, trail: 0.6 }),
    pose(175, { G: [64, 62], phi: 528, eps: 22, r: 1.22, tilt: 0, ff: [-9, -5], bk: 20, heel: 30, fe: -1, back: 1, trail: 0.15 }),
    pose(235, { G: [31, 58], phi: 594, eps: 32, r: 1.3, tilt: -3, ff: [-9, -5], bk: 20, heel: 32, fe: -1, back: 1, bz: 6 }),
    pose(290, { G: [32, 60], phi: 596, eps: 34, r: 1.26, tilt: -3, ff: [-9, -5], bk: 18, heel: 30, fe: -1, back: 1, bz: 6 }),
    pose(355, { G: [64, 50], phi: 570, eps: 30, r: 0.5, ff: [-3, -2], bk: 6, heel: 8, fe: -1, back: 1, bz: 3 }),
    pose(420, { phi: 520 }),
  ],
  // prefers-reduced-motion: 体・足は動かさず、腕とバットだけの短いスイング
  simple: [
    pose(0, {}),
    pose(100, { G: [98, 104], phi: 368, eps: 2, r: 0.6, bz: 3 }),
    pose(170, { sw: 0.25, G: [40, 62], phi: 588, eps: 26, r: 0.9, fe: -1, back: 1, bz: 6 }),
    pose(240, { G: [64, 50], phi: 560, eps: 30, r: 0.4, fe: -1, back: 1, bz: 3 }),
    pose(300, { phi: 520 }),
  ],
};
const STEP_KEYS = ['fe', 'bz', 'back'];

/** 制御点を Catmull-Rom で補間（ステップ値は区間の sw〔既定 0.5〕で切り替え） */
function sampleKeys(keys, t) {
  let i = 0;
  while (i < keys.length - 2 && t > keys[i + 1].t) i++;
  const k0 = keys[Math.max(0, i - 1)], k1 = keys[i], k2 = keys[i + 1], k3 = keys[Math.min(keys.length - 1, i + 2)];
  const u = clamp((t - k1.t) / (k2.t - k1.t || 1), 0, 1);
  const cr = (a, b, c, d) => {
    const m1 = (c - a) / ((k2.t - k0.t) || 1) * (k2.t - k1.t);
    const m2 = (d - b) / ((k3.t - k1.t) || 1) * (k2.t - k1.t);
    const u2 = u * u, u3 = u2 * u;
    return (2 * u3 - 3 * u2 + 1) * b + (u3 - 2 * u2 + u) * m1 + (-2 * u3 + 3 * u2) * c + (u3 - u2) * m2;
  };
  const out = { t };
  for (const key of Object.keys(STANCE)) {
    if (STEP_KEYS.includes(key)) { out[key] = (u >= (k2.sw ?? 0.5) ? k2 : k1)[key]; continue; }
    if (Array.isArray(STANCE[key])) out[key] = [0, 1].map((j) => cr(k0[key][j], k1[key][j], k2[key][j], k3[key][j]));
    else out[key] = cr(k0[key], k1[key], k2[key], k3[key]);
  }
  out.trail = clamp(out.trail, 0, 1);
  return out;
}

/** 2 リンク IK。side=+1/-1 で肘の屈曲側を選ぶ（届かない時は伸び切り）。CSS rotate 角（下向き 0°）を返す */
function solveArm(S, T, side) {
  const { L1, L2 } = BT;
  const dx = T[0] - S[0], dy = T[1] - S[1];
  const d = clamp(Math.hypot(dx, dy), Math.abs(L1 - L2) + 1, L1 + L2 - 0.01);
  const ux = dx / (Math.hypot(dx, dy) || 1), uy = dy / (Math.hypot(dx, dy) || 1);
  const a = (L1 * L1 - L2 * L2 + d * d) / (2 * d);
  const h = Math.sqrt(Math.max(0, L1 * L1 - a * a)) * side;
  const E = [S[0] + a * ux - h * uy, S[1] + a * uy + h * ux];
  const ang = (vx, vy) => Math.atan2(-vx, vy) * 180 / Math.PI;
  const a1 = ang(E[0] - S[0], E[1] - S[1]);
  let a2 = ang(T[0] - E[0], T[1] - E[1]) - a1;
  a2 = ((a2 + 540) % 360) - 180;
  return { a1, a2 };
}

/** バット軸（単位長）の画面投影 [x, y] */
function batVec(phi, eps) {
  const p = phi * Math.PI / 180, e = eps * Math.PI / 180, tx = BT.TILT_X * Math.PI / 180;
  const y1 = -Math.sin(e), z1 = -Math.cos(e) * Math.sin(p);
  return [Math.cos(e) * Math.cos(p), y1 * Math.cos(tx) - z1 * Math.sin(tx)];
}

const r1 = (v) => Math.round(v * 10) / 10;
/** ポーズ → 各パーツの { transform, zIndex?, opacity? } */
function poseStyles(p) {
  const r = p.r, rc = clamp(r, 0, 1);
  const tx = -2 + 4 * r;
  const [px, py] = BT.TORSO_PIVOT;
  const rot = (pt) => {
    const th = p.tilt * Math.PI / 180, x = pt[0] - px, y = pt[1] - py;
    return [px + tx + x * Math.cos(th) - y * Math.sin(th), py + x * Math.sin(th) + y * Math.cos(th)];
  };
  // 肩: 胸の向き β（0=本塁, 90=投手）。構え β=30° では肩が前後に重なり、回転すると左右に開く（後ろ肩が本塁側へ）。
  // 奥（投手側）の肩はカメラ俯角で少し上に見える
  const beta = (30 + 60 * r) * Math.PI / 180, R = BT.SHOULDER;
  const Sb = rot([62 + R * Math.sin(beta), 82 + 0.2 * R * Math.cos(beta)]);
  const Sf = rot([62 - R * Math.sin(beta), 82 - 0.2 * R * Math.cos(beta)]);
  const [bx, by] = batVec(p.phi, p.eps);
  const Hf = p.G, Hb = [p.G[0] + BT.GRIP * bx, p.G[1] + BT.GRIP * by];
  const armB = solveArm(Sb, Hb, 1);        // 後ろ腕: 構えで肘が上、振り出しで腰へ畳む（同じ屈曲側のまま）
  const armF = solveArm(Sf, Hf, p.fe);     // 前腕: インパクトで伸び切り、フォローで反対側へ畳む
  const back = p.back > 0;
  return {
    legF: { transform: `translate(${r1(p.ff[0])}px,${r1(p.ff[1] - p.lift)}px) rotate(${r1(p.lift * 1.6)}deg)` },
    shoeF: { transform: `rotate(${r1(-p.lift * 1.2)}deg)` },
    legB: { transform: `rotate(${r1(-p.bk)}deg)` },
    shoeB: { transform: `rotate(${r1(-p.heel)}deg)` },
    armF: { transform: `translate(${r1(Sf[0])}px,${r1(Sf[1])}px) rotate(${r1(armF.a1)}deg)` },
    foreF: { transform: `rotate(${r1(armF.a2)}deg)` },
    torso: { transform: `translateX(${r1(tx)}px) rotate(${r1(p.tilt)}deg) scaleX(${r1((0.86 + 0.14 * rc) * 100) / 100})` },
    numw: { transform: `translateX(${r1(-11 + 11 * rc)}px)` },
    head: { transform: `translate(${r1(tx * 0.5)}px,${r1(Math.max(0, p.tilt) * 0.3)}px) rotate(${r1(p.tilt * 0.3)}deg)` },
    batw: { transform: `translate(${r1(p.G[0])}px,${r1(p.G[1])}px)`, zIndex: p.bz },
    bat: { transform: `rotateX(${BT.TILT_X}deg) rotateY(${r1(p.phi)}deg) rotateZ(${r1(-p.eps)}deg)` },
    armB: { transform: `translate(${r1(Sb[0])}px,${r1(Sb[1])}px) rotate(${r1(armB.a1)}deg)`, zIndex: back ? 2 : 7 },
    foreB: { transform: `rotate(${r1(armB.a2)}deg)` },
    handF: { transform: `translate(${r1(Hf[0])}px,${r1(Hf[1])}px)`, zIndex: back && p.bz < 6 ? 3 : 8 },
    handB: { transform: `translate(${r1(Hb[0])}px,${r1(Hb[1])}px)`, zIndex: back && p.bz < 6 ? 3 : 8 },
    trail: { opacity: r1(p.trail * 100) / 100 },
  };
}

/** スイングのキーフレーム（パーツ別、WAAPI 用）。モジュール読み込み時に 1 回だけ計算 */
function buildSwing(keys) {
  const dur = keys[keys.length - 1].t;
  const times = [];
  for (let t = 0; t < Math.min(dur, 260); t += 10) times.push(t);
  for (let t = 260; t < dur; t += 20) times.push(t);
  times.push(dur);
  const frames = Object.fromEntries(BT_PARTS.map((k) => [k, []]));
  for (const t of times) {
    const st = poseStyles(sampleKeys(keys, t));
    for (const k of BT_PARTS) frames[k].push({ offset: t / dur, ...st[k] });
  }
  return { dur, frames };
}
/* 打者の始動（投手のモーションに合わせて手を引き、リリースで前足を上げ、ボールが来る間に踏み込む）と見送り。
   時間は投手のモーション・投球の飛行時間に合わせて毎回作る（判定のタイミングは変えない） */
const poseAt = (t, o) => ({ ...STANCE, ...o, t });
const LOAD_POSE = { G: [109, 47], phi: 167, eps: 60, r: -0.07 };
const LIFT_POSE = { ...LOAD_POSE, G: [111, 45], phi: 169, eps: 63, r: -0.13, lift: 12, ff: [-3, -4] };
const PLANT_POSE = { ...LOAD_POSE, r: -0.04, ff: [-5, -3], lift: 0, bk: 3, heel: 2 };
/* 見送り: ストライクはハーフスイング気味に止める（チェックスイング）、ボールはバットを引いて見極める */
const CHECK_POSE = { G: [104, 62], phi: 205, eps: 44, r: 0.2, tilt: 2, ff: [-5, -3], bk: 6, heel: 6 };
const TAKE_POSE = { G: [113, 50], phi: 160, eps: 66, r: -0.1, tilt: -2, ff: [-5, -3], bk: 2 };
const SWINGS = Object.fromEntries(Object.entries(SWING_KEYS).map(([k, keys]) => [k, buildSwing(keys)]));
const STANCE_STYLE = poseStyles({ t: 0, ...STANCE });
/* バントの構え: 体を投手へ向け、バットを胸の前で水平に寝かせる */
const BUNT_STYLE = poseStyles({ t: 0, ...STANCE, G: [92, 86], phi: 8, eps: 4, r: 0.95, tilt: 2, ff: [6, -2], bk: 6, heel: 6, fe: 1, bz: 6, back: 0 });
const styleAttr = (part) => {
  const s = STANCE_STYLE[part];
  return `transform:${s.transform}${s.zIndex != null ? `;z-index:${s.zIndex}` : ''}${s.opacity != null ? `;opacity:${s.opacity}` : ''}`;
};

/** 打者のちびキャラ HTML（data-bt="パーツ名" をアニメーション対象にする） */
function batterHTML(color, number) {
  const P = (part, cls, inner = '') => `<div class="${cls}" data-bt="${part}" style="${styleAttr(part)}">${inner}</div>`;
  const arm = (side) => P(`arm${side}`, `bt-arm bt-arm-${side.toLowerCase()}`, P(`fore${side}`, 'bt-fore'));
  return `<div class="chibi chibi-batter" style="--team:${esc(color)}"><div class="bt-rig">`
    + P('legF', 'bt-leg bt-leg-f', P('shoeF', 'bt-shoe'))
    + P('legB', 'bt-leg bt-leg-b', P('shoeB', 'bt-shoe'))
    + arm('F')
    + P('torso', 'bt-torso', P('numw', 'bt-numw', `<span class="bt-num">${esc(number)}</span>`) + '<i class="bt-belt"></i>')
    + P('head', 'bt-head', '<i class="bt-neck"></i><i class="bt-skull"></i><i class="bt-ear"></i><i class="bt-hair"></i><i class="bt-helmet"></i><i class="bt-flap"></i><i class="bt-logo"></i>')
    + P('batw', 'bt-batw', P('bat', 'bt-bat', '<i class="bt-handle"></i><i class="bt-barrel"></i><i class="bt-knob"></i>'))
    + arm('B')
    + P('handF', 'bt-hand bt-hand-f') + P('handB', 'bt-hand bt-hand-b')
    + P('trail', 'bt-trail')
    + '</div><i class="rx-mark" aria-hidden="true"></i></div>';
}

/*
 * 球審（オリジナルのちびキャラ。紺の上着・黒い帽子・格子のマスク）。ゾーンの横（打者の反対側）から上半身をのぞかせる。
 * 腕は上腕（肩が支点）+ 前腕（肘が支点）+ 拳。シグナルは .ump の sig-* クラスで姿勢を決め、キーフレームで出だしを付ける。
 * .ump-arm-r = 球審の右腕（正面向きなので画面左）
 */
const UMP_ARM = (side) => `<i class="ump-arm ump-arm-${side}"><i class="ump-fore"><i class="ump-fist"><i class="ump-finger"></i></i></i></i>`;
const UMP_HTML = '<div class="ump" data-ref="ump" aria-hidden="true"><div class="ump-rig">'
  + UMP_ARM('r')
  + '<i class="ump-body"><i class="ump-pad"></i><i class="ump-tie"></i></i>'
  + '<i class="ump-head"><i class="ump-face"><i class="ump-eye l"></i><i class="ump-eye r"></i><i class="ump-mouth"></i></i><i class="ump-mask"></i><i class="ump-cap"></i><i class="ump-brim"></i></i>'
  + UMP_ARM('l')
  + '<i class="ump-swirl"></i></div></div>';

/** イベントから安打の塁打数を推定（1..3、不明なら 1） */
function hitBases(event) {
  const n = Number(event.bases ?? event.hitBases ?? event.totalBases);
  if (n >= 1 && n <= 3) return n;
  const s = String(event.hit ?? event.result ?? event.outcome ?? event.detail ?? '').toLowerCase();
  if (s.includes('triple')) return 3;
  if (s.includes('double')) return 2;
  if (s.includes('single')) return 1;
  const t = String(event.text ?? '');
  if (/スリーベース|三塁打/.test(t)) return 3;
  if (/ツーベース|二塁打/.test(t)) return 2;
  return 1;
}

function overlayFor(event) {
  switch (event.kind) {
    case 'ball': return 'ボール';
    case 'strike': return 'ストライク！';
    case 'foul': return 'ファウル';
    case 'hit': return ['ヒット！', 'ツーベース！', 'スリーベース！'][hitBases(event) - 1];
    case 'hr': return event.ball && !event.ball.isHomeRun ? 'ランニングホームラン！' : 'ホームラン！';
    case 'out': return 'アウト';
    case 'double_play': return 'ゲッツー！';
    case 'error': return 'エラー！';
    case 'fielders_choice': return 'フィルダースチョイス';
    case 'sac_fly': return '犠牲フライ';
    case 'strikeout': return '三振！';
    case 'walk': return '四球';
    case 'hbp': return 'デッドボール';
    case 'ibb': return '敬遠';
    case 'sac_bunt': return '送りバント成功！';
    case 'steal': return '盗塁成功！';
    case 'caught_stealing': return 'アウト！（盗塁失敗）';
    default: return '';
  }
}

/** 結果オーバーレイの色・動きの系統（r-hit 黄/赤・r-out 青/白・r-hr 金・r-k 三振 など） */
function resultCls(event) {
  const k = event.kind;
  if (k === 'hr') return 'r-hr';
  if (k === 'hit' || k === 'error') return 'r-hit';
  if (k === 'strikeout') return 'r-k';
  if (k === 'walk' || k === 'hbp' || k === 'ibb') return 'r-walk';
  if (k === 'ball' || k === 'strike' || k === 'foul') return `r-${k} is-light`;
  if (OUT_KINDS.includes(k) || k === 'double_play') return 'r-out';
  return '';
}

/** 打席結果チップ用の短いラベル（打席完了イベントのみ） */
function chipFor(event) {
  switch (event.kind) {
    case 'hit': return ['安打', '二塁打', '三塁打'][hitBases(event) - 1];
    case 'hr': return '本塁打';
    case 'out': return '凡退';
    case 'double_play': return '併殺';
    case 'error': return '失策出塁';
    case 'fielders_choice': return '野選';
    case 'sac_fly': return '犠飛';
    case 'strikeout': return '三振';
    case 'walk': return '四球';
    case 'hbp': return '死球';
    case 'ibb': return '敬遠';
    case 'sac_bunt': return '犠打';
    default: return null;
  }
}

const CONTACT_KINDS = ['foul', 'hit', 'out', 'hr', 'double_play', 'error', 'fielders_choice', 'sac_fly', 'sac_bunt'];
const OUT_KINDS = ['out', 'double_play', 'fielders_choice', 'sac_fly', 'sac_bunt', 'caught_stealing'];

/** 盗塁の結果（event.steal / kind）→ true=成功, false=失敗, null=盗塁なし */
function stealOutcome(event) {
  if (!event) return null;
  if (event.kind === 'steal') return true;
  if (event.kind === 'caught_stealing') return false;
  const st = event.steal;
  if (!st) return null;
  if (typeof st === 'string') return !/out|caught|fail/i.test(st);
  if (typeof st.success === 'boolean') return st.success;
  if (typeof st.safe === 'boolean') return st.safe;
  if (typeof st.out === 'boolean') return !st.out;
  if (st.kind) return st.kind === 'steal' ? true : st.kind === 'caught_stealing' ? false : null; // running / steal_cancelled
  if (st.result) return !/out|caught|fail/i.test(String(st.result));
  return true;
}

/** 特殊能力の色分け（data/engine の SKILLS が無い時の推定） */
function skillType(name) {
  const def = opt('SKILLS')?.[name];
  if (def?.type) return def.type;
  if (/三振|併殺|エラー|×|△|ムラっ気|スロースターター|軽い球|一発|乱調|寸前|負け運|対ピンチ/.test(name)) return 'red';
  if (/製造機|アーチスト|魔術師|ドクター|精密機械|鉄腕|怪物|頭脳|電光石火|変幻自在|大正義|球界/.test(name)) return 'gold';
  return 'blue';
}

export function createGameScreen(el, ctx) {
  const missing = REQUIRED.filter((k) => typeof engine[k] !== 'function');
  if (missing.length) {
    throw new Error(`game.js: engine.js に必要な関数がありません: ${missing.join(', ')}`);
  }
  if (!el) throw new Error('game.js: 描画先要素 el がありません');

  const rng = Math.random;
  let state = null;
  let userTeam = null;
  let cpuTeam = null;
  let phase = 'idle'; // idle | ready | menu | pitching | inplay | fielding | resolve | change | over
  let cursor = { x: 0, y: 0 };   // ミートカーソル（セル単位・ゾーン中心 0）
  let aim = { x: 0, y: 0 };      // 投球の狙い（セル単位・ゾーン中心 0、ゾーン外も可）
  let pitchIdx = 0;              // ユーザー投手の球種インデックス
  let pitchStep = 'select';      // ユーザー投球: 'select'（球種パネル）| 'aim'（コース）
  let buntStance = false;        // バントの構え
  let swingPref = 'meet';        // タッチで選んだ打ち方（'meet' | 'power' | 'bunt'）。キーボードでは常に 'meet'
  let prefBatterId = null;       // バントを選んだ打者（打者が変わったらミートに戻す）
  let powerFlashUntil = 0;       // 強振カーソルを見せる期限
  let steal = null;              // 盗塁の企図 { baseIndex, from, to }
  const held = new Set();        // 押し続けている矢印
  let loopRaf = 0;
  let loopLast = 0;
  let dialKey = '';              // 球種パネルの再構築判定
  let windup = null;             // 投球のタイミングリング { start, pressedAt, grade }
  let lastGrade = null;          // 直前のユーザー投球の判定（結果テロップ用）
  let tickerText = '';
  let rafId = 0;
  const timers = new Set();
  const listeners = [];
  const atBatChips = {};         // playerId → ['安打', ...]
  let flight = null;             // 投球アニメ情報
  let lastBatting = null;
  let destroyed = false;
  let dom = {};
  let diff = DIFFICULTY.normal;
  let hitRaf = 0;
  let autoPitchTimer = 0;
  let swingTimer = 0;
  let duckTimer = 0;
  let fieldView = null;          // 守備ビュー（fielding.js）
  let guess = null;
  let chartQueued = false;
  let subsMenu = null;           // 采配メニュー（subs.js）
  let ffView = null;             // 守備オートの早送り（fastforward.js）
  let ffDeclinedKey = '';        // 「ふつうに見る」を選んだ半イニング（その回は早送りしない）
  let logSeen = 0;               // 表示済みの state.log の長さ（交代イベント検出用）
  let holdStart = 0;             // 矢印を押し始めた時刻（カーソル加速用。全部離したら 0）
  const talk = createCommentary(Math.random); // 実況
  let atBatKey = '';             // 実況: 打席の切り替わり検出（打者 id + 攻撃側）
  let pitchOfAtBat = 0;          // 打席の何球目か
  let chanceOn = false;          // チャンステーマを流しているか
  let chanceShownFor = '';       // 「チャンス！」バナーを出した打席
  let fxSkip = null;             // ホームラン演出のスキップ（タップ/Z）
  let pitchInfoTimer = 0;
  let lastResultAt = 0;          // 結果の実況を出した時刻（次の打者紹介を少し待つ）
  let sbLast = {};               // バックスクリーンのビジョン: 前回書いた文字（変わったときだけ DOM を書き換える）
  let lastEventSide = null;      // 直前のプレーの攻撃側（サヨナラの判定）
  let umpTimer = 0;              // 球審のシグナルを戻すタイマー
  let reactIds = [];             // 打者・投手のリアクションのタイマー

  /** サウンド呼び出し（ctx.sound 未定義・未知の名前でも安全） */
  /** タッチ端末（touch.js が body.touch を付ける）。実況のヒントをタッチ向けにする */
  const touchUI = () => typeof document !== 'undefined' && !!document.body?.classList?.contains('touch');
  const play = (name) => { try { ctx.sound?.play?.(name); } catch (e) { /* ignore */ } };
  /** BGM を一時的に下げる（ctx.music 未定義でも安全） */
  const duckMusic = (ms) => {
    try { ctx.music?.duck?.(true); } catch (e) { /* ignore */ }
    clearTimeout(duckTimer);
    duckTimer = setTimeout(() => { duckTimer = 0; try { ctx.music?.duck?.(false); } catch (e) { /* ignore */ } }, ms);
  };

  // ---------- helpers ----------
  const later = (fn, ms) => {
    const id = setTimeout(() => { timers.delete(id); if (!destroyed) fn(); }, ms);
    timers.add(id);
    return id;
  };
  const cancel = (id) => { if (id) { clearTimeout(id); timers.delete(id); } };
  const clearTimers = () => { timers.forEach(clearTimeout); timers.clear(); autoPitchTimer = 0; };
  const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());

  const battingSide = (s = state) => {
    const b = engine.summary(s)?.batting;
    if (b === 'away' || b === 'home') return b;
    return s.half === 'top' ? 'away' : 'home';
  };
  const fieldingSide = (s = state) => (battingSide(s) === 'away' ? 'home' : 'away');
  const userSide = () => state.userSide || 'away';
  const userBatting = () => battingSide() === userSide();

  // ---------- 設定（試合中に変わっても次の投球から反映） ----------
  const coarsePointer = () => typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches;
  /** 自分で投げるか（pitchMode 既定 'manual'） */
  const manualPitching = () => ctx.settings?.pitchMode !== 'cpu';
  /** 守備の操作（'manual' | 'assist' | 'auto'。既定 'assist'） */
  const fieldMode = () => (['manual', 'assist', 'auto'].includes(ctx.settings?.fieldMode) ? ctx.settings.fieldMode : 'assist');
  /** ユーザーの打球の見せ方（'all' | 'big' | 'off'。既定 'all'） */
  const watchPlays = () => (['all', 'big', 'off'].includes(ctx.settings?.watchPlays) ? ctx.settings.watchPlays : 'all');
  /** 打撃アシストのレベル 0〜3（null/未設定 = タッチ端末 2・デスクトップ 1） */
  const assistLevel = () => {
    const v = ctx.settings?.battingAssist;
    if (v !== null && v !== undefined && v !== 'auto' && [0, 1, 2, 3].includes(Number(v))) return Number(v);
    return coarsePointer() || touchUI() ? 2 : 1;
  };
  const batAssist = () => BAT_ASSIST[assistLevel()] || BAT_ASSIST[0];

  const inningLabel = (s = state) => engine.summary(s)?.inningLabel || `${s.inning}回${s.half === 'top' ? '表' : '裏'}`;
  const scores = () => engine.summary(state)?.score || { away: 0, home: 0 };

  const userPitches = () => {
    const p = engine.getPitcher(state);
    const list = (p?.pitching?.pitches || []).map((q) => ({ type: q.type, name: q.name || PITCH_TYPES[q.type]?.name || q.type, level: q.level, dir: pitchDir(q.type) }));
    if (!list.some((q) => q.type === 'fastball')) list.unshift({ type: 'fastball', name: PITCH_TYPES.fastball?.name || 'ストレート', level: null, dir: '●' });
    else list.sort((a, b) => (a.type === 'fastball' ? -1 : b.type === 'fastball' ? 1 : 0));
    return list;
  };

  const breakOf = (type, pitcher) => {
    if (typeof engine.pitchBreak === 'function') {
      try {
        const b = engine.pitchBreak(pitcher, type);
        if (b && Number.isFinite(Number(b.dx)) && Number.isFinite(Number(b.dy))) return { dx: Number(b.dx), dy: Number(b.dy) };
      } catch (e) { /* fall back */ }
    }
    const t = PITCH_TYPES[type] || { dx: 0, dy: 0 };
    const flip = pitcher?.throws === '左' ? -1 : 1;
    return { dx: (Number(t.dx) || 0) * flip, dy: Number(t.dy) || 0 };
  };

  /** 投球位置（セル単位、中心0）→ ボール左上 px */
  const locToPx = (loc) => ({ left: ZONE_CX + loc.x * CELL - BALL_HALF, top: ZONE_CY + loc.y * CELL - BALL_HALF });
  /** 狙い（セル単位・中心 0）: pos 優先、無ければ zone + offset */
  const aimOf = (pitch) => (validLoc(pitch.pos)
    ? { x: Number(pitch.pos.x), y: Number(pitch.pos.y) }
    : { x: pitch.zone.x - 1 + (pitch.offset?.x || 0), y: pitch.zone.y - 1 + (pitch.offset?.y || 0) });
  const predictLoc = (pitch) => {
    const b = breakOf(pitch.type, engine.getPitcher(state));
    const a = aimOf(pitch);
    return { x: clamp(a.x + b.dx, -2.6, 2.6), y: clamp(a.y + b.dy, -2.6, 2.6) };
  };
  const validLoc = (l) => l && Number.isFinite(Number(l.x)) && Number.isFinite(Number(l.y));
  /** 連続座標 → 最寄りのセル（0..2） */
  const nearestCell = (p) => ({ x: clamp(Math.round(p.x) + 1, 0, 2), y: clamp(Math.round(p.y) + 1, 0, 2) });
  /** エンジンが pitchInput.pos を解釈するか（pitchLocation に pos を渡して確かめる。結果はキャッシュ） */
  let posProbe = null;
  const enginePos = () => {
    if (posProbe !== null) return posProbe;
    try {
      const l = engine.pitchLocation(state, { type: 'fastball', zone: { x: 1, y: 1 }, pos: { x: 2, y: 0 } }, () => 0.5);
      posProbe = Number(l?.x) > 0.6;
    } catch (e) { posProbe = false; }
    return posProbe;
  };

  /** 球種の変化方向（パワプロ表記 = 投手目線の矢印）。engine.pitchDirection → PITCH_DIRECTIONS（左投手は左右反転）→ dx/dy から推定 */
  const MIRROR = { '←': '→', '→': '←', '↙': '↘', '↘': '↙', '↖': '↗', '↗': '↖' };
  function pitchDir(type) {
    if (type === 'fastball') return '●'; // パネル中央はストレート
    const pitcher = engine.getPitcher(state);
    if (typeof engine.pitchDirection === 'function') {
      try { const d = engine.pitchDirection(type, pitcher?.throws === '左' ? '左' : '右'); if (DIR_VEC[d]) return DIR_FOLD[d] || d; } catch (e) { /* fall back */ }
    }
    const lefty = pitcher?.throws === '左';
    const d = opt('PITCH_DIRECTIONS')?.[type];
    if (d && DIR_VEC[d]) { const m = lefty ? (MIRROR[d] || d) : d; return DIR_FOLD[m] || m; }
    const t = PITCH_TYPES[type] || { dx: 0, dy: 0 };
    // dx は打者（カメラ）視点なので投手目線では左右逆
    const sx = Math.abs(t.dx) >= 0.3 ? -Math.sign(t.dx) * (lefty ? -1 : 1) : 0;
    const sy = Math.abs(t.dy) >= 0.3 ? Math.sign(t.dy) : 0;
    const k = Object.keys(DIR_VEC).find((d) => DIR_VEC[d][0] === sx && DIR_VEC[d][1] === sy && d !== '●') || '↓';
    return DIR_FOLD[k] || k;
  }

  /** ミートカーソルの大きさ（セル単位）。engine.meetCursor 優先、無ければミート力から */
  function cursorSize(mode) {
    const batter = engine.getBatter(state);
    if (typeof engine.meetCursor === 'function') {
      try {
        const c = engine.meetCursor(batter, mode, state);
        if (c && Number(c.rx) > 0 && Number(c.ry) > 0) return { rx: Number(c.rx), ry: Number(c.ry), coreR: Number(c.coreR) > 0 ? Number(c.coreR) : 0.1 };
      } catch (e) { /* fall back */ }
    }
    const con = clamp(Number(batter?.contact) || 50, 1, 99) / 99;
    const k = mode === 'power' ? 0.62 : mode === 'bunt' ? 1.35 : 1;
    const rx = (0.38 + 0.42 * con) * k;
    return { rx, ry: rx * 0.66, coreR: 0.11 };
  }

  /** 制球のばらつき（セル単位の半径）。低い制球・スタミナ切れほど大きい */
  function controlSpread() {
    const p = engine.getPitcher(state);
    const T = engine.TUNING || {};
    const k = ((Number(p?.pitching?.control) || 50) - 50) / 49;
    const st = staminaOf(p);
    const fat = st.cur < 20 ? (20 - st.cur) / 20 : 0;
    const sigma = (T.sigmaBase ?? 0.72) - (T.sigmaK ?? 0.2) * k + 0.12 * fat;
    return clamp(sigma * (1.05 + 0.35 * (1 - st.ratio)), 0.25, 1.6);
  }

  /** 調子（state.condition[playerId] → CONDITIONS[label]） */
  function conditionOf(player) {
    let label = state.condition?.[player?.id];
    if (typeof engine.conditionOf === 'function') { try { label = engine.conditionOf(state, player?.id) ?? label; } catch (e) { /* ignore */ } }
    if (label == null) return null;
    const def = opt('CONDITIONS')?.[label];
    if (def) return { label, arrow: def.arrow || '→', color: def.color || '#FFD54A' };
    return null;
  }
  const condHTML = (player) => {
    const c = conditionOf(player);
    return c ? `<span class="cond-arrow" style="color:${esc(c.color)}" title="調子: ${esc(c.label)}">${esc(c.arrow)}</span>` : '';
  };

  /** 特殊能力チップ（最大 3 つ + '+n'） */
  function skillChips(player) {
    const raw = player?.skills || [];
    const list = raw.map((k) => (typeof k === 'string' ? k : k?.name)).filter(Boolean);
    if (!list.length) return '';
    const order = { gold: 0, blue: 1, red: 2 };
    const typed = list.map((n) => ({ n, t: skillType(n) })).sort((a, b) => (order[a.t] ?? 1) - (order[b.t] ?? 1));
    const shown = typed.slice(0, 3).map(({ n, t }) => {
      const desc = opt('SKILLS')?.[n]?.desc;
      return `<span class="skill-chip is-${esc(t)}" style="background:${SKILL_COLORS[t] || SKILL_COLORS.blue}"${desc ? ` title="${esc(desc)}"` : ''}>${esc(n)}</span>`;
    });
    if (typed.length > 3) shown.push(`<span class="skill-chip is-more" title="${esc(typed.slice(3).map((x) => x.n).join('・'))}">+${typed.length - 3}</span>`);
    return shown.join('');
  }

  /** 盗塁できる走者（ユーザー攻撃中・投球前）: 一塁走者（二塁が空き）／二塁走者（三塁が空き） */
  function stealCandidate() {
    if (!state || !userBatting()) return null;
    const b = state.bases || [];
    if (b[0] && !b[1]) return { baseIndex: 0, from: 0, to: 1 };
    if (b[1] && !b[2]) return { baseIndex: 1, from: 1, to: 2 };
    return null;
  }

  // ---------- template ----------
  function template() {
    const away = state.teams.away;
    const home = state.teams.home;
    const cells = [];
    for (let y = 0; y < 3; y++) for (let x = 0; x < 3; x++) cells.push(`<div class="zone-cell" data-x="${x}" data-y="${y}"></div>`);
    const lamps = (cls, n) => Array.from({ length: n }, () => `<i class="cl ${cls}"></i>`).join('');
    const pitcher = engine.getPitcher(state);
    return `
<div class="game">
  <div class="game-field">${stadiumSVG()}</div>
  <header class="game-header">
    <div class="hteam away"><span class="team-badge" style="background:${esc(away.color)}">${esc(away.short)}</span><span class="team-name">${esc(away.name)}</span><span class="score-num" data-score="away">0</span></div>
    <div class="inning" data-ref="inning"></div>
    <div class="hteam home"><span class="score-num" data-score="home">0</span><span class="team-name">${esc(home.name)}</span><span class="team-badge" style="background:${esc(home.color)}">${esc(home.short)}</span></div>
    <div class="gh-sit">
      <div class="count-box" data-ref="count" role="img" aria-label="カウント">
        <div class="cb-row cb-b"><b>B</b><span data-lamps="b">${lamps('cl-b', 3)}</span></div>
        <div class="cb-row cb-s"><b>S</b><span data-lamps="s">${lamps('cl-s', 2)}</span></div>
        <div class="cb-row cb-o"><b>O</b><span data-lamps="o">${lamps('cl-o', 2)}</span></div>
      </div>
      <div class="runners"><i class="base b2" data-base="1"></i><i class="base b3" data-base="2"></i><i class="base b1" data-base="0"></i><i class="steal-runner" data-ref="steal-runner"></i></div>
    </div>
    <div class="gh-btns">
      <button type="button" class="menu-btn chart-btn" data-ref="chart" title="配球と狙い球（P）">配球</button>
      <button type="button" class="menu-btn subs-btn" data-ref="subs" title="選手交代（Esc）">采配</button>
      <button type="button" class="menu-btn" data-ref="menu">メニュー</button>
    </div>
  </header>

  <aside class="panel panel-left" data-ref="pitcher-panel">
    <div class="panel-head"><span class="role-chip">投手</span><span class="panel-name" data-ref="p-name"></span><span class="cond" data-ref="p-cond"></span><span class="hand-chip" data-ref="p-meta"></span></div>
    <div class="velo-row"><span class="lbl">球速</span><b data-ref="p-velo">-</b><small>km/h</small><span class="power-chip" data-ref="p-power" title="球威"></span></div>
    <div class="stamina-row"><span class="lbl">スタミナ</span><div class="stamina-bar"><i data-ref="p-stamina"></i></div><b data-ref="p-stamina-num">100</b></div>
    <ul class="pitch-list" data-ref="p-pitches"></ul>
    <div class="skills" data-ref="p-skills"></div>
    <div class="pitch-count"><span>投球数</span><b data-ref="p-count">0</b><span>奪三振</span><b data-ref="p-k">0</b><span>自責点</span><b data-ref="p-r">0</b></div>
    <div class="pitch-read" data-ref="read"></div>
  </aside>

  <aside class="panel panel-right" data-ref="batter-panel">
    <div class="panel-head"><span class="role-chip is-bat">打者</span><span class="panel-name" data-ref="b-name"></span><span class="cond" data-ref="b-cond"></span><span class="hand-chip" data-ref="b-hand"></span></div>
    <div class="order-line" data-ref="b-meta"></div>
    <div class="abilities" data-ref="b-abilities"></div>
    <div class="skills" data-ref="b-skills"></div>
    <div class="today"><div class="today-title">本日の成績</div><div class="today-chips" data-ref="b-today"></div></div>
  </aside>

  ${chibiHTML('chibi-pitcher', teamColor('field'), pitcher?.number ?? '', PITCHER_ARMS + '<i class="rx-mark" aria-hidden="true"></i>')}
  <div data-ref="batter-wrap">${batterHTML(teamColor('bat'), '')}</div>
  ${UMP_HTML}

  <div class="zone">${cells.join('')}</div>
  <div class="c-mitt" data-ref="mitt" aria-hidden="true"><i class="cm-web"></i><i class="cm-pocket"></i><i class="cm-thumb"></i></div>
  <div class="ghost" data-ref="ghost"></div>
  <div class="land-mark" data-ref="land-mark"></div>
  <div class="auto-hint" data-ref="auto-hint">${esc(AUTO_HINT)}</div>
  <div class="cursor" data-ref="cursor"><i class="cursor-core" data-ref="cursor-core"></i></div>
  <div class="aim-ring" data-ref="aim-ring"></div>
  <div class="aim" data-ref="aim"></div>
  <div class="windup-ring" data-ref="windup-ring"></div>
  <div class="shin-flash" data-ref="shin">カキーン！</div>
  <div class="impact-flash" data-ref="impact"></div>
  <div class="pitch-info" data-ref="pitch-info"><b data-ref="pi-type"></b><span data-ref="pi-kmh"></span><em class="pi-grade" data-ref="pi-grade"></em></div>
  <div class="pitch-sel" data-ref="pitch-sel"></div>
  <div class="grade-pop" data-ref="grade-pop"></div>
  <div class="chance-banner" data-ref="chance">チャンス！</div>
  <div class="key-hint" data-ref="key-hint"></div>
  <div class="bat-tags"><span class="tag-steal" data-ref="steal-prompt">盗塁: S</span><span class="tag-bunt" data-ref="bunt-tag">バント</span></div>
  <div class="pitch-dial" data-ref="dial"></div>
  <div class="ball-shadow" data-ref="ball-shadow"></div>
  <div class="ball" data-ref="ball" style="opacity:0"></div>
  <div class="spark" data-ref="spark"></div>

  <div class="ticker"><span class="ticker-tag">実況</span><span class="ticker-text"><span class="tk-inner" data-ref="ticker"></span></span></div>

  <div class="dpad">
    <button type="button" class="dpad-btn up" data-key="up" aria-label="上">▲</button>
    <button type="button" class="dpad-btn left" data-key="left" aria-label="左">◀</button>
    <button type="button" class="dpad-btn right" data-key="right" aria-label="右">▶</button>
    <button type="button" class="dpad-btn down" data-key="down" aria-label="下">▼</button>
    <button type="button" class="dpad-btn center" data-key="center" aria-label="カーソルを中心へ（V / Shift）" title="カーソルを中心へ（V / Shift）">◎</button>
  </div>
  <div class="mini-btns" data-ref="mini-btns">
    <button type="button" class="mini-btn" data-key="bunt">バント<small>C</small></button>
    <button type="button" class="mini-btn steal" data-key="steal" data-ref="steal-btn">盗塁<small>S</small></button>
  </div>
  <div class="action-btns">
    <button type="button" class="btn-x" data-key="x" aria-label="X"><b>X</b><small data-ref="x-label">強振</small></button>
    <button type="button" class="btn-z" data-key="z" aria-label="Z"><b>Z</b><small data-ref="z-label">ミート</small></button>
  </div>

  <div class="inning-board" data-ref="board" aria-live="polite"></div>
  <div class="walkoff" data-ref="walkoff"></div>
  <div class="overlay" data-ref="overlay"><div class="overlay-big" data-ref="overlay-big"></div><div class="overlay-sub" data-ref="overlay-sub"></div></div>
</div>`;
  }

  function teamColor(which) {
    const side = which === 'bat' ? battingSide() : fieldingSide();
    return state.teams[side]?.color || '#E5484D';
  }

  function cacheDom() {
    const q = (s) => el.querySelector(s);
    dom = {
      root: q('.game'),
      scoreAway: q('[data-score="away"]'),
      scoreHome: q('[data-score="home"]'),
      inning: q('[data-ref="inning"]'),
      count: q('[data-ref="count"]'),
      lampsB: el.querySelectorAll('[data-lamps="b"] .cl'),
      lampsS: el.querySelectorAll('[data-lamps="s"] .cl'),
      lampsO: el.querySelectorAll('[data-lamps="o"] .cl'),
      bases: [q('[data-base="0"]'), q('[data-base="1"]'), q('[data-base="2"]')],
      menu: q('[data-ref="menu"]'),
      read: q('[data-ref="read"]'),
      chart: q('[data-ref="chart"]'),
      subs: q('[data-ref="subs"]'),
      pName: q('[data-ref="p-name"]'),
      pCond: q('[data-ref="p-cond"]'),
      bCond: q('[data-ref="b-cond"]'),
      pSkills: q('[data-ref="p-skills"]'),
      bSkills: q('[data-ref="b-skills"]'),
      cursorCore: q('[data-ref="cursor-core"]'),
      aim: q('[data-ref="aim"]'),
      aimRing: q('[data-ref="aim-ring"]'),
      windupRing: q('[data-ref="windup-ring"]'),
      shin: q('[data-ref="shin"]'),
      dial: q('[data-ref="dial"]'),
      stealPrompt: q('[data-ref="steal-prompt"]'),
      buntTag: q('[data-ref="bunt-tag"]'),
      stealRunner: q('[data-ref="steal-runner"]'),
      miniBtns: q('[data-ref="mini-btns"]'),
      stealBtn: q('[data-ref="steal-btn"]'),
      pMeta: q('[data-ref="p-meta"]'),
      pVelo: q('[data-ref="p-velo"]'),
      pPower: q('[data-ref="p-power"]'),
      piGrade: q('[data-ref="pi-grade"]'),
      pitchSel: q('[data-ref="pitch-sel"]'),
      gradePop: q('[data-ref="grade-pop"]'),
      pStamina: q('[data-ref="p-stamina"]'),
      pStaminaNum: q('[data-ref="p-stamina-num"]'),
      bHand: q('[data-ref="b-hand"]'),
      ghost: q('[data-ref="ghost"]'),
      landMark: q('[data-ref="land-mark"]'),
      autoHint: q('[data-ref="auto-hint"]'),
      spark: q('[data-ref="spark"]'),
      ballShadow: q('[data-ref="ball-shadow"]'),
      pPitches: q('[data-ref="p-pitches"]'),
      pCount: q('[data-ref="p-count"]'),
      bName: q('[data-ref="b-name"]'),
      bMeta: q('[data-ref="b-meta"]'),
      bAbilities: q('[data-ref="b-abilities"]'),
      bToday: q('[data-ref="b-today"]'),
      pitcherChibi: q('.chibi-pitcher'),
      batterChibi: q('.chibi-batter'),
      batterWrap: q('[data-ref="batter-wrap"]'),
      mitt: q('[data-ref="mitt"]'),
      batterNum: q('.chibi-batter .bt-num'),
      cells: el.querySelectorAll('.zone-cell'),
      cursor: q('[data-ref="cursor"]'),
      ball: q('[data-ref="ball"]'),
      ticker: q('[data-ref="ticker"]'),
      overlay: q('[data-ref="overlay"]'),
      overlayBig: q('[data-ref="overlay-big"]'),
      overlaySub: q('[data-ref="overlay-sub"]'),
      xLabel: q('[data-ref="x-label"]'),
      zLabel: q('[data-ref="z-label"]'),
      impact: q('[data-ref="impact"]'),
      pitchInfo: q('[data-ref="pitch-info"]'),
      piType: q('[data-ref="pi-type"]'),
      piKmh: q('[data-ref="pi-kmh"]'),
      chance: q('[data-ref="chance"]'),
      keyHint: q('[data-ref="key-hint"]'),
      pK: q('[data-ref="p-k"]'),
      pR: q('[data-ref="p-r"]'),
      field: q('.game-field'),
      ump: q('[data-ref="ump"]'),
      board: q('[data-ref="board"]'),
      walkoff: q('[data-ref="walkoff"]'),
      bMark: q('.chibi-batter .rx-mark'),
      pMark: q('.chibi-pitcher .rx-mark'),
      sb: Object.fromEntries([...el.querySelectorAll('.game-field [data-sb]')].map((n) => [n.dataset.sb, n])),
    };
    sbLast = {};
  }

  function bindInputs() {
    const on = (node, type, fn, opts) => { if (!node) return; node.addEventListener(type, fn, opts); listeners.push([node, type, fn, opts]); };
    el.querySelectorAll('.game > .dpad [data-key], .game > .action-btns [data-key], .game > .mini-btns [data-key]').forEach((btn) => {
      on(btn, 'pointerdown', (e) => { e.preventDefault(); handleKey(btn.dataset.key); });
      on(btn, 'pointerup', () => handleKeyUp(btn.dataset.key));
      on(btn, 'pointerleave', () => handleKeyUp(btn.dataset.key));
      on(btn, 'pointercancel', () => handleKeyUp(btn.dataset.key));
      on(btn, 'contextmenu', (e) => e.preventDefault());
    });
    if (typeof window !== 'undefined') on(window, 'blur', () => { held.clear(); holdStart = 0; });
    // マウス: 球種カードのクリック = 決定、コース選び中のクリック = 狙いをその位置へ（タッチは touch.js が扱う）
    on(dom.root, 'pointerdown', (e) => {
      if (e.pointerType !== 'mouse' || e.button !== 0 || destroyed || !state || subsMenu || fieldView) return;
      if (fxSkip && !e.target.closest?.('button, .panel, .game-header')) { e.preventDefault(); fxSkip(); return; } // 演出・結果表示をクリックでスキップ
      const card = e.target.closest?.('.pitch-dial.show [data-pitch]');
      if (card) { e.preventDefault(); tapPitch(Number(card.dataset.pitch), ''); return; }
      if (e.target.closest?.('button, .panel, .game-header')) return;
      if (manualPitching() && !userBatting() && phase === 'ready' && pitchStep === 'aim') {
        const r = dom.root.getBoundingClientRect();
        const k = r.width > 0 ? r.width / 1280 : 1;
        const p = stageToCell((e.clientX - r.left) / k, (e.clientY - r.top) / k);
        aim.x = clamp(p.x, -AIM_LIMIT, AIM_LIMIT);
        aim.y = clamp(p.y, -AIM_LIMIT, AIM_LIMIT);
        renderControls();
      }
    });
    on(dom.menu, 'click', (e) => { e.preventDefault(); if (!subsMenu) ctx.go?.('title'); });
    on(dom.chart, 'click', () => { dom.chart.blur(); handleKey('chart'); });
    on(dom.subs, 'click', (e) => {
      e.preventDefault();
      dom.subs.blur();
      if (canOpenSubs()) openSubs();
      else if (!subsMenu) { tickerText = '采配は投球の合間にできます'; render(); }
    });
  }

  // ---------- render (patch) ----------
  function abilityBadge(label, value, r) {
    const color = RANK_COLORS[r] || '#9E9E9E';
    const fg = r === 'C' ? '#1C2B4B' : '#fff';
    return `<div class="ability"><span class="ability-label">${esc(label)}</span><span class="ability-badge" style="background:${esc(color)};color:${fg}">${esc(r)}</span><span class="ability-value">${esc(value)}</span></div>`;
  }

  /** 投手の残りスタミナ（state.stamina は playerId → 残量、満タン = pitching.stamina） */
  function staminaOf(pitcher) {
    const max = Number(pitcher?.pitching?.stamina) || 0;
    const cur = state.stamina?.[pitcher?.id];
    const c = typeof cur === 'number' ? cur : max;
    let ratio = max > 0 ? clamp(c / max, 0, 1) : 0;
    // エンジンが残りスタミナの割合（0..100）を出していればそれを表示に使う
    const pct = Number(state.staminaPct?.[pitcher?.id]);
    if (Number.isFinite(pct)) ratio = clamp(pct > 1 ? pct / 100 : pct, 0, 1);
    return { cur: c, ratio, pct: Math.round(ratio * 100) };
  }

  /** 能力の表示値（engine.effectiveStats があれば調子などの補正込み） */
  function shownStats(player) {
    if (player && typeof engine.effectiveStats === 'function') {
      try { const e = engine.effectiveStats(state, player); if (e && typeof e === 'object') return { ...player, ...e }; } catch (e) { /* fall back */ }
    }
    return player;
  }

  /** 球種の球速比（ストレート = 1） */
  const speedRatio = (type) => {
    const v = Number(PITCH_TYPES[type]?.speed);
    return v > 0.4 && v <= 1.2 ? v : (PITCH_SPEED[type] ?? 0.9);
  };
  /** 球種の基準球速（km/h。スタミナ切れで少し落ちる） */
  function baseKmh(pitcher, type) {
    const v = Number(pitcher?.pitching?.velocity) || 140;
    const st = pitcher ? staminaOf(pitcher) : { cur: 50 };
    const fat = st.cur < 20 ? (20 - st.cur) / 20 : 0;
    return v * speedRatio(type) - 4 * fat;
  }
  /** 表示用の球速（event.pitch に球速があれば優先、無ければ基準 ±1） */
  function pitchKmh(pitcher, type, ev) {
    const k = Number(ev?.pitch?.kmh ?? ev?.pitch?.speed ?? ev?.pitch?.velocity);
    if (k > 60 && k < 200) return Math.round(k);
    return Math.round(baseKmh(pitcher, type) + (Math.random() * 3 - 1.5));
  }
  /** 投球の到達時間（ms）。engine.pitchFlightMs 優先、無ければ球速から */
  function flightMsFor(pitcher, type, kmhOverride) {
    const slow = userBatting() ? batAssist().flight : 1; // 打撃アシスト 3: 遅い球
    return Math.round(flightMsBase(pitcher, type, kmhOverride) * slow);
  }
  function flightMsBase(pitcher, type, kmhOverride) {
    const dname = DIFFICULTY[ctx.settings?.difficulty] ? ctx.settings.difficulty : 'normal';
    if (typeof engine.pitchFlightMs === 'function') {
      try {
        const v = Number(engine.pitchFlightMs(pitcher, type, dname, kmhOverride > 0 ? { state, kmh: kmhOverride } : { state }));
        if (Number.isFinite(v) && v >= 200 && v <= 3000) return Math.round(v);
      } catch (e) { /* fall back */ }
    }
    if (!pitcher?.pitching?.velocity) return diff.flight;
    const kmh = Math.max(90, kmhOverride > 0 ? kmhOverride : baseKmh(pitcher, type));
    return Math.round(clamp(FLIGHT_BASE_MS * Math.pow(FLIGHT_REF_KMH / kmh, FLIGHT_EXP) * (diff.speedK || 1), 360, 1400));
  }

  function render() {
    if (!state || !dom.root) return;
    const sc = scores();
    dom.scoreAway.textContent = sc.away;
    dom.scoreHome.textContent = sc.home;
    dom.inning.textContent = inningLabel();
    dom.root.classList.toggle('is-night', isNight());
    const b = state.balls ?? 0, s = state.strikes ?? 0, o = state.outs ?? 0;
    dom.lampsB.forEach((l, i) => l.classList.toggle('on-b', i < b));
    dom.lampsS.forEach((l, i) => l.classList.toggle('on-s', i < s));
    dom.lampsO.forEach((l, i) => l.classList.toggle('on-o', i < o));
    dom.count?.setAttribute('aria-label', `カウント ${b}ボール ${s}ストライク ${o}アウト`);
    const bases = state.bases || [null, null, null];
    dom.bases.forEach((n, i) => n && n.classList.toggle('on', !!bases[i]));

    // pitcher panel
    const fSide = fieldingSide();
    const pitcher = engine.getPitcher(state);
    const userPitching = !userBatting();
    if (pitcher) {
      dom.pName.textContent = pitcher.name;
      dom.pMeta.textContent = `${pitcher.throws}投`;
      dom.pVelo.textContent = pitcher.pitching?.velocity ?? '-';
      if (dom.pPower) {
        // 球威（pitching.power 1〜99。engine.effectiveStats が power を返せば調子込み）。無ければ出さない
        const raw = Number(pitcher.pitching?.power);
        let e = null;
        try { e = typeof engine.effectiveStats === 'function' ? engine.effectiveStats(state, pitcher) : null; } catch (er) { e = null; }
        // 実効球威（engine.effectiveStats の pitchPower: 調子・疲労・重い球など込み）→ 無ければ data の pitching.power
        const ep = Number(e?.pitchPower);
        const pw = ep > 0 ? clamp(ep, 1, 99) : raw > 0 ? clamp(raw, 1, 99) : NaN;
        if (Number.isFinite(pw) && pw > 0) {
          const r = typeof engine.powerRank === 'function' ? engine.powerRank(pw) : rank(Math.round(pw));
          dom.pPower.style.display = '';
          dom.pPower.innerHTML = `<i>球威</i><b style="background:${esc(RANK_COLORS[r] || '#9E9E9E')};color:${r === 'C' ? '#1C2B4B' : '#fff'}">${esc(r)}</b>`;
          dom.pPower.title = `球威 ${Math.round(pw)}`;
        } else dom.pPower.style.display = 'none';
      }
      const st = staminaOf(pitcher);
      dom.pStamina.style.width = `${st.pct}%`;
      dom.pStamina.classList.toggle('low', st.ratio < 0.3);
      dom.pStamina.classList.toggle('mid', st.ratio >= 0.3 && st.ratio < 0.6);
      if (dom.pStaminaNum) dom.pStaminaNum.textContent = st.pct;
      const pst = state.stats?.[pitcher.id];
      if (dom.pK) dom.pK.textContent = pst?.k ?? 0;
      if (dom.pR) dom.pR.textContent = pst?.er ?? 0;
      if (dom.pitcherChibi) dom.pitcherChibi.classList.toggle('lefty', pitcher.throws === '左');
      const list = userPitches();
      dom.pPitches.innerHTML = list.map((p, i) => `<li class="pitch-item${manualPitching() && userPitching && i === pitchIdx ? ' selected' : ''}" data-type="${esc(p.type)}" title="${esc(p.name)}${p.type !== 'fastball' ? ` 変化量${esc(p.level ?? 0)}` : ''}"><span><em class="pi-dir">${p.dir === '●' ? '' : esc(p.dir)}</em>${esc(p.name)}</span>${p.type !== 'fastball' ? levelBars(p.level, 'pi-lv') : ''}</li>`).join('');
      if (dom.pCond) dom.pCond.innerHTML = condHTML(pitcher);
      if (dom.pSkills) dom.pSkills.innerHTML = skillChips(pitcher);
      dom.pCount.textContent = state.pitchesBy?.[pitcher.id] ?? 0;
      const trend = engine.batteryReport(state);
      const frequent = PITCH_TYPES[trend.readType]?.name;
      dom.read.textContent = frequent
        ? (userPitching ? frequent + 'を読まれそう！' : frequent + 'が多め。次は？')
        : trend.seen ? '直近' + trend.seen + '球　高め ' + trend.high + '・低め ' + trend.low
        : userPitching ? '球種と高さを変えてみよう' : '「配球」で次の１球を予想！';
      if (dom.pitcherChibi) {
        dom.pitcherChibi.style.setProperty('--team', state.teams[fSide]?.color || '#1E88E5');
        const body = dom.pitcherChibi.querySelector('.chibi-body');
        if (body) body.textContent = pitcher.number;
      }
    }

    // batter panel
    const bSide = battingSide();
    const batter0 = engine.getBatter(state);
    const batter = batter0 ? shownStats(batter0) : batter0;
    if (batter) {
      const view = engine.lineupView(state, bSide).find((l) => l.id === batter.id);
      const order = view ? view.slot + 1 : ((state.batterIndex?.[bSide] ?? 0) % 9) + 1;
      const pos = view?.pos || batter.pos || '';
      dom.bName.textContent = batter.name;
      dom.bMeta.innerHTML = `<b>${order}番</b>・${esc(POS_NAMES[pos] || pos)}`;
      if (dom.bHand) dom.bHand.textContent = `${batter.bats}打`;
      if (dom.bCond) dom.bCond.innerHTML = condHTML(batter);
      if (dom.bSkills) dom.bSkills.innerHTML = skillChips(batter);
      const traj = clamp(Number(batter.trajectory) || 1, 1, 4);
      dom.bAbilities.innerHTML = [
        abilityBadge('弾道', traj, ['D', 'C', 'B', 'A'][traj - 1]),
        abilityBadge('ミート', batter.contact, rank(batter.contact)),
        abilityBadge('パワー', batter.power, rank(batter.power)),
        abilityBadge('走力', batter.speed, rank(batter.speed)),
      ].join('');
      const st = state.stats?.[batter.id];
      const chips = [];
      if (st) {
        chips.push(`${st.ab ?? 0}打数${st.h ?? 0}安打`);
        if (st.hr) chips.push(`${st.hr}本塁打`);
        if (st.rbi) chips.push(`${st.rbi}打点`);
      }
      (atBatChips[batter.id] || []).forEach((c) => chips.push(c));
      if (!chips.length) chips.push('第1打席');
      dom.bToday.innerHTML = chips.map((c) => `<span class="chip">${esc(c)}</span>`).join('');

      if (dom.batterChibi) {
        const lefty = batter.bats === '左';
        dom.batterChibi.style.setProperty('--team', state.teams[bSide]?.color || '#E5484D');
        dom.batterChibi.style.left = `${lefty ? BATTER_LEFT_L : BATTER_LEFT_R}px`;
        dom.batterChibi.style.top = `${BATTER_TOP}px`;
        dom.batterChibi.style.transform = lefty ? `scale(-${BATTER_SCALE}, ${BATTER_SCALE})` : `scale(${BATTER_SCALE})`;
        dom.batterChibi.classList.toggle('lefty', !!lefty);
        if (dom.batterNum) dom.batterNum.textContent = batter.number;
        // 球審は打者の反対側（右打者ならゾーンの右）からのぞく
        dom.ump?.classList.toggle('at-l', !!lefty);
      }
    }
    updateBoard(batter);

    // zone / cursor / 投球パネル
    const batting = userBatting();
    const selecting = !batting && phase === 'ready' && pitchStep === 'select';
    const auto = autoFielding();
    if (dom.root) dom.root.classList.toggle('is-auto', auto);
    if (dom.autoHint) dom.autoHint.classList.toggle('show', auto && (phase === 'ready' || phase === 'pitching') && !subsMenu);
    if (dom.xLabel) dom.xLabel.textContent = batting ? '強振' : auto ? '' : selecting ? '' : '球種';
    if (dom.zLabel) dom.zLabel.textContent = batting ? (buntStance ? 'バント' : 'ミート') : auto ? '早送り' : selecting ? '決定' : '投げる';
    const cand = batting && phase === 'ready' ? stealCandidate() : null;
    const canSteal = !!cand && typeof engine.attemptSteal === 'function';
    if (dom.stealPrompt) {
      dom.stealPrompt.classList.toggle('show', canSteal || (!!steal && !steal.done));
      dom.stealPrompt.textContent = steal ? `盗塁スタート！（S:取消）` : '盗塁: S';
      dom.stealPrompt.classList.toggle('is-go', !!steal);
    }
    if (dom.buntTag) dom.buntTag.classList.toggle('show', batting && buntStance);
    if (dom.miniBtns) dom.miniBtns.style.display = batting ? '' : 'none';
    if (dom.stealBtn) dom.stealBtn.classList.toggle('is-disabled', !canSteal && !steal);
    renderDial();
    renderControls();
    const status = chartQueued ? '予約中' : guess === 'fast' ? '直球待ち' : guess === 'break' ? '変化待ち' : '配球';
    if (dom.chart.dataset.status !== status) {
      dom.chart.dataset.status = status;
      dom.chart.textContent = status + (touchUI() ? '' : ' P');
    }
    if (dom.subs) dom.subs.classList.toggle('is-disabled', !canOpenSubs() && !subsMenu);
    if (dom.ticker.textContent !== tickerText) { dom.ticker.textContent = tickerText; fitTicker(); }
    if (dom.keyHint) {
      const showHint = batting && (phase === 'ready' || phase === 'pitching') && !subsMenu;
      dom.keyHint.classList.toggle('show', showHint);
      if (showHint) { const h = readyHint(); if (dom.keyHint.textContent !== h) dom.keyHint.textContent = h; }
    }
  }

  /** 実況の文が枠より長いときは、少し待ってから左へ流す */
  function fitTicker() {
    const n = dom.ticker;
    const box = n?.parentElement;
    if (!n || !box) return;
    n.classList.remove('scroll');
    const over = n.scrollWidth - box.clientWidth;
    if (over > 4) {
      n.style.setProperty('--tk-shift', `${-(over + 12)}px`);
      n.style.setProperty('--tk-dur', `${clamp(over / 70, 1.2, 6).toFixed(2)}s`);
      void n.offsetWidth;
      n.classList.add('scroll');
    }
  }

  /** 球種の目安の球速（km/h。調子・疲労込みの実効球速 × 球種の比率） */
  function estKmh(pitcher, type) {
    const eff = pitcher ? shownStats(pitcher) : null;
    const v = Number(eff?.velocity) || Number(pitcher?.pitching?.velocity) || 140;
    const st = pitcher ? staminaOf(pitcher) : { cur: 50 };
    const fat = st.cur < 20 ? (20 - st.cur) / 20 : 0;
    return Math.round(v * speedRatio(type) - 4 * fat);
  }

  /**
   * 球種ボタン（プロ野球ゲームの球種選択を参考にしたオリジナルのカード）: 変化方向の矢印・球種名・変化量・目安の球速。
   * キーボードは矢印で選ぶ（方向へ寄せる。↑ = ストレート）→ Z で決定。タッチ・クリックは 1 回で決定してコース選びへ。
   */
  function renderDial() {
    if (!dom.dial) return;
    const show = manualPitching() && !userBatting() && phase === 'ready' && pitchStep === 'select' && !subsMenu;
    dom.dial.classList.toggle('show', show);
    renderPitchSel();
    if (!show) return;
    const list = userPitches();
    const pitcher = engine.getPitcher(state);
    const key = `${pitcher?.id}|${list.map((p) => `${p.type}:${p.level}:${p.dir}`).join(',')}|${pitchIdx}|${staminaOf(pitcher).pct}`;
    if (key === dialKey) return;
    dialKey = key;
    const cards = list.map((p, i) => {
      const arrow = p.dir === '●' ? '●' : p.dir;
      const lv = p.type === 'fastball' ? '<span class="pt-lv-fb">まっすぐ</span>' : levelBars(p.level);
      return `<div class="dial-pitch pt-card${i === pitchIdx ? ' selected' : ''}" role="button" data-pitch="${i}" data-dir="${esc(p.dir)}">`
        + `<b class="pt-arrow${p.dir === '●' ? ' is-fb' : ''}">${esc(arrow)}</b>`
        + `<span class="pt-main"><span class="dp-name">${esc(p.name)}</span>${lv}</span>`
        + `<span class="dp-velo">${estKmh(pitcher, p.type)}<small>km/h</small></span></div>`;
    }).join('');
    dom.dial.innerHTML = `<div class="dial-title">球種をえらぶ</div><div class="pt-grid n${Math.min(list.length, 6)}">${cards}</div>`
      + '<div class="dial-hint">矢印:球種（↑ストレート）　Z:決定 → コース → Z で投球</div><div class="dial-hint-touch">投げる球種をタップ！</div>';
  }

  /** コース選び・投球中に出す「選んだ球種」チップ（X / 球種ボタンで選び直し） */
  function renderPitchSel() {
    const n = dom.pitchSel;
    if (!n) return;
    const show = manualPitching() && !userBatting() && phase === 'ready' && (pitchStep === 'aim' || pitchStep === 'windup') && !subsMenu;
    n.classList.toggle('show', show);
    if (!show) return;
    const p = userPitches()[pitchIdx];
    const pitcher = engine.getPitcher(state);
    const txt = p ? `${p.dir === '●' ? '' : p.dir} ${p.name}　${estKmh(pitcher, p.type)}km/h` : '';
    const hint = pitchStep === 'windup' ? (touchUI() ? 'リングが重なったら「いま！」' : 'リングが重なったら Z！')
      : (touchUI() ? 'タップ/ドラッグでコース →「投げる」' : '矢印:コース　Z:投げる　X:球種');
    const html = `<b>${esc(txt)}</b><span>${esc(hint)}</span>`;
    if (n.innerHTML !== html) n.innerHTML = html;
  }

  /** ミートカーソル・投球カーソルの位置と大きさ（毎フレーム） */
  function renderControls() {
    if (!dom.root || !state) return;
    const batting = userBatting();
    const showCursor = batting && phase !== 'over' && phase !== 'change' && !fieldView;
    if (dom.cursor) {
      dom.cursor.style.display = showCursor ? '' : 'none';
      if (showCursor) {
        const mode = buntStance ? 'bunt' : (now() < powerFlashUntil || swingPref === 'power') ? 'power' : 'meet';
        const c0 = cursorSize(mode);
        const k = batAssist().cursor; // 打撃アシスト: 見た目のカーソルも判定（batInput.assist / pos の寄せ）と同じだけ大きく
        const c = { rx: c0.rx * k, ry: c0.ry * k, coreR: c0.coreR * k };
        dom.cursor.classList.toggle('is-assist', k > 1);
        dom.cursor.style.left = `${(ZONE_CX + cursor.x * CELL).toFixed(1)}px`;
        dom.cursor.style.top = `${(ZONE_CY + cursor.y * CELL).toFixed(1)}px`;
        dom.cursor.style.width = `${(c.rx * 2 * CELL).toFixed(1)}px`;
        dom.cursor.style.height = `${(c.ry * 2 * CELL).toFixed(1)}px`;
        dom.cursor.classList.toggle('is-power', mode === 'power');
        dom.cursor.classList.toggle('is-bunt', mode === 'bunt');
        if (dom.cursorCore) {
          const d = `${(c.coreR * 2 * CELL).toFixed(1)}px`;
          dom.cursorCore.style.width = d;
          dom.cursorCore.style.height = d;
        }
      }
    }
    const showAim = manualPitching() && !batting && phase === 'ready' && (pitchStep === 'aim' || pitchStep === 'windup') && !subsMenu;
    if (dom.aim) {
      dom.aim.style.display = showAim ? '' : 'none';
      dom.aimRing.style.display = showAim ? '' : 'none';
      if (showAim) {
        const x = ZONE_CX + aim.x * CELL, y = ZONE_CY + aim.y * CELL;
        const g = windup?.grade ? GRADES[windup.grade] : null;
        const r = controlSpread() * CELL * (g ? g.spread : 1);
        dom.aimRing.classList.toggle('is-nice', !!g && g.spread < 1);
        dom.aimRing.classList.toggle('is-miss', !!g && g.spread > 1);
        dom.aim.style.left = `${x.toFixed(1)}px`;
        dom.aim.style.top = `${y.toFixed(1)}px`;
        dom.aimRing.style.left = `${x.toFixed(1)}px`;
        dom.aimRing.style.top = `${y.toFixed(1)}px`;
        dom.aimRing.style.width = `${(r * 2).toFixed(1)}px`;
        dom.aimRing.style.height = `${(r * 2).toFixed(1)}px`;
        const out = Math.abs(aim.x) > 1.5 || Math.abs(aim.y) > 1.5;
        dom.aim.classList.toggle('is-out', out);
      }
    }
    if (dom.windupRing) {
      const w = showAim && windup && !windup.pressedAt;
      dom.windupRing.style.display = w ? '' : 'none';
      dom.root.classList.toggle('ring-on', !!w); // 縮むリングの間は実況を薄くしてリングを見せる
      if (w) {
        const k = clamp((now() - windup.start) / WINDUP_MS, 0, 1);
        const r = controlSpread() * CELL * WINDUP_R0 * (1 - k);
        dom.windupRing.style.left = `${(ZONE_CX + aim.x * CELL).toFixed(1)}px`;
        dom.windupRing.style.top = `${(ZONE_CY + aim.y * CELL).toFixed(1)}px`;
        dom.windupRing.style.width = `${(r * 2).toFixed(1)}px`;
        dom.windupRing.style.height = `${(r * 2).toFixed(1)}px`;
        const gr = gradeAt(k);
        dom.windupRing.classList.toggle('in-window', gr === 'best' || gr === 'good');
        dom.windupRing.classList.toggle('is-best', gr === 'best');
      }
    }
  }

  /** 押し続けている矢印の方向（正規化） */
  function heldVector() {
    let vx = 0, vy = 0;
    held.forEach((k) => { const v = ARROW_VEC[k]; if (v) { vx += v[0]; vy += v[1]; } });
    const len = Math.hypot(vx, vy);
    return len ? [vx / len, vy / len] : [0, 0];
  }

  /** 押し続けている時間に応じたカーソル速度（セル/秒）。設定「カーソル速度」1〜5 で倍率 */
  function cursorSpeedNow() {
    const lv = clamp(Math.round(Number(ctx.settings?.cursorSpeed) || 3), 1, 5);
    const k = CURSOR_SPEED_K[lv - 1];
    const ms = holdStart ? now() - holdStart : 0;
    const ramp = clamp((ms - CURSOR_HOLD_MS) / CURSOR_RAMP_MS, 0, 1);
    return (CURSOR_V0 + (CURSOR_VMAX - CURSOR_V0) * ramp * ramp * (3 - 2 * ramp)) * k;
  }
  const heldArrows = () => [...held].some((k) => ARROW_VEC[k]);

  /** ミートカーソルを中心へ戻す */
  function recenterCursor() {
    if (!userBatting() || !((phase === 'ready' || phase === 'pitching') && !flight?.swung)) return;
    cursor = { x: 0, y: 0 };
    holdStart = heldArrows() ? now() : 0;
    renderControls();
    restartAnim(dom.cursor, 'recenter');
  }

  /** カーソル移動のフレームループ（矢印を押している間なめらかに動く） */
  function loop(ts) {
    if (destroyed) return;
    const dt = loopLast ? clamp((ts - loopLast) / 1000, 0, 0.05) : 0;
    loopLast = ts;
    if (state && dom.root && !subsMenu && !fieldView && held.size) {
      const [vx, vy] = heldVector();
      if (userBatting()) {
        if ((phase === 'ready' || phase === 'pitching') && !flight?.swung) {
          const v = cursorSpeedNow();
          cursor.x = clamp(cursor.x + vx * v * dt, -CURSOR_LIMIT, CURSOR_LIMIT);
          cursor.y = clamp(cursor.y + vy * v * dt, -CURSOR_LIMIT, CURSOR_LIMIT);
        }
      } else if (phase === 'ready' && pitchStep === 'aim') {
        aim.x = clamp(aim.x + vx * AIM_SPEED * dt, -AIM_LIMIT, AIM_LIMIT);
        aim.y = clamp(aim.y + vy * AIM_SPEED * dt, -AIM_LIMIT, AIM_LIMIT);
      }
    }
    // ロックオン: 到達までに「カーソル → 到達点」の距離を flight.lock の割合だけ縮める（指数的に寄せる）
    if (dt > 0 && flight && flight.lock > 0 && !flight.swung && !flight.done && phase === 'pitching' && !subsMenu && !fieldView && userBatting()) {
      const tgt = flight.finalLoc;
      if (validLoc(tgt)) {
        const k = 1 - Math.pow(1 - flight.lock, (dt * 1000) / Math.max(200, flight.ms));
        cursor.x = clamp(cursor.x + (tgt.x - cursor.x) * k, -CURSOR_LIMIT, CURSOR_LIMIT);
        cursor.y = clamp(cursor.y + (tgt.y - cursor.y) * k, -CURSOR_LIMIT, CURSOR_LIMIT);
      }
    }
    if (windup && phase === 'ready' && pitchStep === 'windup') {
      const t = now();
      if (windup.pressedAt ? t - windup.pressedAt >= RELEASE_MS : t - windup.start >= WINDUP_MS) releasePitch();
    }
    renderControls();
    loopRaf = requestAnimationFrame(loop);
  }

  // ---------- overlay ----------
  /** skippable: SKIP_MIN_MS 後から Z / Enter / タップで then へ飛べる（結果・交代のテロップ） */
  function showOverlay(big, sub, ms, then, cls = '', skippable = false) {
    dom.overlayBig.textContent = big;
    dom.overlaySub.textContent = sub || '';
    dom.overlay.className = `overlay ${cls}`.trim();
    void dom.overlay.offsetWidth; // 連続表示でもスタンプのアニメを頭から
    // 長い文言（「〇〇の攻撃」など）はステージ幅に収まるよう文字を縮める
    dom.overlayBig.style.fontSize = '';
    const w = dom.overlayBig.scrollWidth, maxW = Math.min(1180, (dom.overlay.clientWidth || 1200) - 20); // 縦向きは表示幅が狭い（css/portrait.css）
    if (w > maxW) dom.overlayBig.style.fontSize = `${Math.floor(parseFloat(getComputedStyle(dom.overlayBig).fontSize) * maxW / w)}px`;
    dom.overlay.classList.add('show');
    let done = false;
    let id = 0;
    const finish = (skipped) => {
      if (done) return;
      done = true;
      cancel(id);
      if (fxSkip === skip) fxSkip = null;
      dom.overlay.className = skipped ? 'overlay' : `overlay ${cls}`.trim(); // フェードアウト中も色・大きさを保つ
      if (then) then();
    };
    const skip = () => finish(true);
    id = later(() => finish(false), ms);
    if (skippable) later(() => { if (!done && !fxSkip) fxSkip = skip; }, SKIP_MIN_MS);
  }

  // ---------- swing animation ----------
  let swingAnims = [];
  /** スイング（キー押下・CPU 打者共通）。パーツ別の WAAPI キーフレーム（SWINGS）を再生 */
  function swingAnim(mode) {
    const n = dom.batterChibi;
    if (!n) return;
    if (mode === 'bunt') { setBuntPose(true); buntPoke(); return; }
    const kind = mode === 'power' ? 'power' : 'meet';
    const reduce = reduceMotion();
    let sw = SWINGS[reduce ? 'simple' : kind];
    // 始動（踏み込み）の途中・後なら、その姿勢からスイングをつなぐ（前足はもう着いているので上げ直さない）
    const cur = !reduce && currentLoadPose();
    if (cur) {
      const base = SWING_KEYS[kind];
      const { t: _t, ...from } = cur;
      sw = buildSwing([poseAt(0, from), poseAt(base[1].t, { ...base[1], ff: from.ff, lift: Math.min(from.lift, 3) }), ...base.slice(2)]);
    }
    cancelLoad();
    const cls = `swing-${kind}`;
    swingAnims.forEach((a) => { try { a.cancel(); } catch (e) { /* ignore */ } });
    swingAnims = [];
    n.classList.remove('swing-meet', 'swing-power');
    void n.offsetWidth; // reflow して再生し直す
    n.classList.add(cls);
    if (typeof n.animate === 'function') {
      n.querySelectorAll('[data-bt]').forEach((part) => {
        const frames = sw.frames[part.dataset.bt];
        if (frames) swingAnims.push(part.animate(frames, { duration: sw.dur, easing: 'linear' }));
      });
    }
    clearTimeout(swingTimer);
    swingTimer = setTimeout(() => { n.classList.remove(cls); swingTimer = 0; }, Math.max(sw.dur, SWING_MS[kind]) + 40);
  }

  // ---------- 打者の始動・見送り・走り出し（見た目だけ。判定・時間は変えない） ----------
  let loadAnims = [], loadKeys = null, loadStart = 0;
  function reduceMotion() {
    return typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
  }
  function cancelLoad() {
    loadAnims.forEach((a) => { try { a.cancel(); } catch (e) { /* ignore */ } });
    loadAnims = [];
    loadKeys = null;
    dom.batterChibi?.classList.remove('loading');
  }
  /** 始動アニメの今の姿勢（再生中でなければ null） */
  function currentLoadPose() {
    if (!loadKeys) return null;
    const end = loadKeys[loadKeys.length - 1].t;
    return sampleKeys(loadKeys, clamp(now() - loadStart, 0, end));
  }
  /** 打者のパーツへ姿勢の列 keys を再生（最後の姿勢で止める） */
  function playBatterKeys(keys) {
    const n = dom.batterChibi;
    const from = currentLoadPose();
    cancelLoad();
    if (!n || typeof n.animate !== 'function' || reduceMotion() || buntStance || n.classList.contains('bunting')) return;
    if (swingAnims.some((a) => a.playState === 'running')) return;
    if (from) { const { t: _t, ...p } = from; keys = [poseAt(0, p), ...keys.slice(1)]; }
    const sw = buildSwing(keys);
    loadKeys = keys;
    loadStart = now();
    n.classList.add('loading');
    n.querySelectorAll('[data-bt]').forEach((part) => {
      const frames = sw.frames[part.dataset.bt];
      if (frames) loadAnims.push(part.animate(frames, { duration: sw.dur, easing: 'linear', fill: 'forwards' }));
    });
  }
  /** 投手のモーション中: 手を引いてタイミングを取る */
  function batterLoad(ms) {
    playBatterKeys([poseAt(0, {}), poseAt(ms * 0.35, {}), poseAt(ms * 0.8, LOAD_POSE), poseAt(ms, LOAD_POSE)]);
  }
  /** リリース〜到達: 前足を上げて踏み込む（到達の少し前に着地） */
  function batterStride(ms) {
    playBatterKeys([poseAt(0, LOAD_POSE), poseAt(ms * 0.32, LIFT_POSE), poseAt(ms * 0.74, PLANT_POSE), poseAt(ms, PLANT_POSE)]);
  }
  /** 見送り: ストライク近辺はバットを止める、ボールは引いて見極める → 構えに戻る */
  function batterTake(loc) {
    if (!loadKeys) return;
    const close = validLoc(loc) && Math.abs(loc.x) <= 1.6 && Math.abs(loc.y) <= 1.6;
    const P = close ? CHECK_POSE : TAKE_POSE;
    playBatterKeys([poseAt(0, {}), poseAt(close ? 70 : 110, P), poseAt(close ? 300 : 340, P), poseAt(close ? 560 : 600, {})]);
  }
  /** 打球が前に飛んだ: バットを置いて一塁へ走り出す */
  function batterRunOut() {
    const n = dom.batterChibi, w = dom.batterWrap;
    if (!n || !w || reduceMotion()) return;
    later(() => {
      if (destroyed || (phase !== 'inplay' && phase !== 'fielding')) return;
      cancelLoad();
      restartAnim(n, 'drop-bat');
      restartAnim(w, 'run-out');
    }, 380);
  }
  function resetBatterMotion() {
    cancelLoad();
    dom.batterWrap?.classList.remove('run-out');
    dom.batterChibi?.classList.remove('drop-bat');
  }

  /** バントの構え（on）／通常の構え（off）へ。各パーツのインライン transform を差し替える */
  function setBuntPose(on) {
    const n = dom.batterChibi;
    if (!n) return;
    const st = on ? BUNT_STYLE : STANCE_STYLE;
    cancelLoad();
    n.classList.toggle('bunting', !!on);
    n.querySelectorAll('[data-bt]').forEach((part) => {
      const v = st[part.dataset.bt];
      if (!v) return;
      part.style.transform = v.transform;
      if (v.zIndex != null) part.style.zIndex = v.zIndex;
      if (v.opacity != null) part.style.opacity = v.opacity;
    });
  }

  function setBuntStance(on) {
    if (buntStance === !!on) return;
    buntStance = !!on;
    if (!buntStance && swingPref === 'bunt') swingPref = 'meet'; // C でバントをやめた → タッチの選択もミートへ
    setBuntPose(buntStance);
    if (buntStance) play('select');
    render();
  }

  /** バットを差し出す（バントの当て） */
  function buntPoke() {
    const n = dom.batterChibi;
    if (!n) return;
    restartAnim(n, 'bunt-poke');
  }

  // ---------- flow ----------
  function readyHint() {
    if (!userBatting() && !manualPitching()) return AUTO_HINT;
    if (touchUI()) {
      if (userBatting()) return assistLevel() >= 2 ? 'ボールが来たらタップ！（ドラッグでカーソル）' : 'タップ:ゾーンでスイング・ドラッグでカーソル';
      return pitchStep === 'aim' ? 'タップ/ドラッグでコース（ゾーン外も可）→「投げる」→ リングが重なったらもう一度' : '投げる球種をタップ';
    }
    if (userBatting()) return '矢印:カーソル Z:ミート X:強振 C:バント S:盗塁 Enter:見送り';
    return pitchStep === 'aim'
      ? '矢印:コース（ゾーン外も可）  Z:投げる → リングが重なった瞬間にもう一度 Z  X:球種'
      : '矢印:球種を選ぶ（↑:ストレート）  Z:決定  Esc:さいはい';
  }

  function enterReady() {
    if (destroyed) return;
    phase = 'ready';
    flight = null;
    resetBall();
    const list = userPitches();
    if (pitchIdx >= list.length) pitchIdx = 0;
    pitchStep = 'select';
    windup = null;
    dialKey = '';
    resetBatterMotion();
    if (buntStance) { buntStance = false; setBuntPose(false); }
    else if (dom.batterChibi?.classList.contains('bunting')) setBuntPose(false);
    // タッチでバントを選んでいたら同じ打者の間は構えを続ける（打者が変わったらミートへ）
    if (swingPref === 'bunt') {
      if (userBatting() && engine.getBatter(state)?.id === prefBatterId) { buntStance = true; setBuntPose(true); }
      else swingPref = 'meet';
    }
    if (steal) clearSteal();
    clearReactions();
    // 自分で投げない試合形式: 疲れたユーザー投手は自動で交代（CPU と同じ基準）
    if (autoManageUserPitcher()) {
      phase = 'resolve';
      render();
      showSubs(takeNewSubs(), () => enterReady());
      return;
    }
    // 守備オート（CPU が投げて CPU が守る）: 半イニングを早送りで見せる（設定 fastForward、既定 'on'）
    if (fastForwardOn() && autoFielding() && !state.pending && !engine.isGameOver(state) && ffDeclinedKey !== halfKey()) {
      startFastForward();
      return;
    }
    // 打席の切り替わり: 打者紹介の実況（結果の実況を少し読ませてから）
    const side = battingSide();
    const key = `${side}:${state.batterIndex?.[side] ?? ''}:${engine.getBatter(state)?.id ?? ''}`;
    const newAtBat = key !== atBatKey;
    if (newAtBat) {
      atBatKey = key;
      pitchOfAtBat = 0;
      let intro = null;
      try { intro = talk.atBatStart(talkCtx()); } catch (e) { console.warn(e); }
      if (intro) {
        const wait = Math.max(0, 1500 - (now() - lastResultAt));
        if (wait < 120) tickerText = intro;
        else later(() => { if (atBatKey === key && !fxSkip) { tickerText = intro; render(); } }, wait);
      }
    }
    updateChance(newAtBat);
    render();
    if (chartQueued && canOpenSubs()) { showChart(); return; }
    scheduleAutoPitch();
  }

  const halfKey = (s = state) => `${s.inning}${s.half}`;
  /** 守備オートの早送りを使うか（投球 CPU・守備オート・fastForward が 'off' でない） */
  const fastForwardOn = () => ctx.settings?.fastForward !== 'off' && fieldMode() === 'auto' && !manualPitching();

  /** 守備の半イニングを早送り画面（js/fastforward.js）で進める。state・成績・ログは onPlay で受け取る */
  function startFastForward() {
    cancel(autoPitchTimer);
    autoPitchTimer = 0;
    phase = 'fastforward';
    if (dom.overlay) dom.overlay.className = 'overlay';
    const speed = [2, 4, 'end'].includes(ctx.settings?.ffSpeed) ? ctx.settings.ffSpeed : 2;
    ffView = createFastForward(dom.root, {
      engine, state, rng, speed, userSide: userSide(), sound: ctx.sound,
      onPlay(event, st, step) {
        const prev = step.prev;
        const before = engine.getBatter(prev);
        const chip = chipFor(event);
        if (chip && before) (atBatChips[before.id] ||= []).push(chip);
        if (step.ball && !step.ball.isHomeRun) bumpDebug('inplay');
        if (step.resolves) bumpDebug('resolves');
        lastEventSide = battingSide(prev);
        state = st;
        logSeen = (st.log || []).length; // 交代は早送りのログに出したので、あとで交代のオーバーレイを出さない
        // 実況（ティッカー）: 打席の結果のときだけ
        if (chip || event.kind === 'hbp' || event.kind === 'ibb') {
          let line = null;
          const prevSide = battingSide(prev);
          try {
            const pid = engine.getPitcher(prev)?.id;
            line = talk.result(talkCtx({
              event, prevLead: leadOf(prev, prevSide), lead: leadOf(st, prevSide), over: engine.isGameOver(st),
              halfChanged: battingSide(st) !== prevSide, stats: st.stats?.[before?.id] || {},
              pitcherK: st.stats?.[pid]?.k ?? 0, outs: st.outs ?? 0,
            }, prev));
          } catch (e) { console.warn(e); }
          const fact = event.text || overlayFor(event);
          tickerText = line ? `${fact ? `${fact}　` : ''}${line}` : fact;
        }
      },
      onDone(st, info) {
        const v = ffView;
        ffView = null;
        try { v?.destroy(); } catch (e) { /* ignore */ }
        if (destroyed) return;
        state = st;
        logSeen = (st.log || []).length;
        if (info.reason === 'normal' || info.reason === 'error' || info.reason === 'limit') ffDeclinedKey = halfKey();
        lastResultAt = 0;
        phase = 'resolve';
        render();
        if (['normal', 'error', 'limit', 'notDefending'].includes(info.reason) && !engine.isGameOver(state)) enterReady(); // 同じ半イニングの続きをふつうに
        else afterResult(); // 3 アウト → 攻守交代の表示 → 打席 / 試合終了 → GAME SET
      },
    });
  }

  /** ユーザーの守備中で、CPU が代わりに投げる状態か */
  function autoFielding() {
    return !manualPitching() && !!state && !userBatting();
  }

  /** ユーザー投手のスタミナ切れ → 救援投手へ自動交代（engine.changePitcher の既定 = CPU と同じ選択）。交代したら true */
  function autoManageUserPitcher() {
    if (!autoFielding() || state.pending || state.over || engine.isGameOver(state) || typeof engine.changePitcher !== 'function') return false;
    // エンジンが継投を管理する（autoUserPitcher + cpuManage）ときは二重に交代させない
    if (state.autoUserPitcher && typeof engine.cpuManage === 'function') return false;
    const side = userSide();
    const cur = engine.getPitcher(state);
    if (!cur || staminaOf(cur).cur >= USER_RELIEF_STAMINA) return false;
    try {
      if (typeof engine.availablePitchers === 'function' && !engine.availablePitchers(state, side).length) return false;
      const next = engine.changePitcher(state, side);
      if (!next || engine.getPitcher(next)?.id === cur.id) return false;
      state = next;
      return true;
    } catch (e) {
      console.warn(e);
      return false;
    }
  }

  // ---------- 盗塁 ----------
  /** ヘッダーの走者ダイヤモンド上の走者マーカー（塁 index → 中心座標 px） */
  const RUNNER_XY = [[48, 30], [30, 12], [12, 30], [30, 48]];
  function showStealRunner(mode) {
    const n = dom.stealRunner;
    if (!n || !steal) return;
    const [fx, fy] = RUNNER_XY[steal.from] || RUNNER_XY[0];
    const [tx, ty] = RUNNER_XY[steal.to] || RUNNER_XY[1];
    n.style.setProperty('--fx', `${fx}px`);
    n.style.setProperty('--fy', `${fy}px`);
    n.style.setProperty('--tx', `${tx}px`);
    n.style.setProperty('--ty', `${ty}px`);
    n.classList.remove('lead', 'run', 'safe', 'out');
    void n.offsetWidth;
    n.classList.add(mode);
  }
  function clearSteal() {
    steal = null;
    dom.stealRunner?.classList.remove('lead', 'run', 'safe', 'out');
  }

  function toggleSteal() {
    if (phase !== 'ready' || !userBatting()) return;
    if (steal) {
      // 取り消し
      if (typeof engine.cancelSteal === 'function') {
        try { const r = engine.cancelSteal(state); state = r?.state ?? r ?? state; } catch (e) { console.warn(e); }
      }
      clearSteal();
      tickerText = '盗塁をやめた';
      render();
      return;
    }
    const cand = stealCandidate();
    if (!cand) { tickerText = '盗塁できるランナーがいません'; render(); return; }
    if (typeof engine.attemptSteal !== 'function') { tickerText = '盗塁は準備中です（エンジン未対応）'; render(); return; }
    const prev = state;
    let r;
    try { r = engine.attemptSteal(state, userSide(), cand.baseIndex); } catch (e) {
      tickerText = e?.message || '盗塁できません';
      render();
      return;
    }
    steal = cand;
    play('select');
    const runner = engine.summary(prev)?.runners?.[cand.baseIndex];
    // その場で決着するエンジン（{state, event:{kind:'steal'|'caught_stealing'}}）
    if (r?.event && STEAL_KINDS.includes(r.event.kind)) {
      cancel(autoPitchTimer);
      autoPitchTimer = 0;
      showStealRunner('run');
      phase = 'pitching';
      later(() => applyResult(prev, { state: r.state ?? state, event: r.event }), 700);
      return;
    }
    state = r?.state ?? (r && r.teams ? r : state);
    showStealRunner('lead');
    tickerText = `${runner?.name ?? 'ランナー'}、スタートを切る構え！`;
    render();
    // 投球を少し早める
    cancel(autoPitchTimer);
    autoPitchTimer = later(() => { autoPitchTimer = 0; if (phase === 'ready' && !subsMenu) startCpuPitch(false); }, 650);
  }

  function scheduleAutoPitch() {
    cancel(autoPitchTimer);
    autoPitchTimer = 0;
    if (phase !== 'ready') return;
    if (autoFielding()) {
      autoPitchTimer = later(() => { autoPitchTimer = 0; if (phase === 'ready' && !subsMenu) cpuThrow(); }, AUTO_PITCH_MS);
      return;
    }
    if (!userBatting()) return;
    autoPitchTimer = later(() => { autoPitchTimer = 0; if (phase === 'ready' && !subsMenu) startCpuPitch(false); }, CPU_PITCH_DELAY_MS);
  }

  /** ボール・影・ゴーストを初期状態へ */
  function resetBall() {
    if (hitRaf) { cancelAnimationFrame(hitRaf); hitRaf = 0; }
    if (dom.ball) { dom.ball.style.opacity = '0'; dom.ball.classList.remove('flying'); }
    if (dom.ballShadow) { dom.ballShadow.style.opacity = '0'; dom.ballShadow.classList.remove('pitch'); dom.ballShadow.style.transform = ''; }
    if (dom.ghost) { dom.ghost.classList.remove('show'); dom.ghost.style.opacity = '0'; }
    if (dom.landMark) dom.landMark.classList.remove('show');
    mittHide();
  }

  // ---------- 捕手のミット（構え → 変化に合わせて寄せる → 捕球でパン） ----------
  function mittAt(loc) {
    const m = dom.mitt;
    if (!m || !validLoc(loc)) return;
    const p = locToPx({ x: Number(loc.x), y: Number(loc.y) });
    m.style.left = `${(p.left + BALL_HALF).toFixed(1)}px`;
    m.style.top = `${(p.top + BALL_HALF).toFixed(1)}px`;
    m.classList.add('on');
  }
  function mittHide() { dom.mitt?.classList.remove('on', 'pop', 'move'); }
  function mittPop() { if (dom.mitt?.classList.contains('on')) restartAnim(dom.mitt, 'pop'); }

  /**
   * 投手の投球モーション（セット → 足を上げる → 腕を振る）。毎回同じ長さ ms のあと release() でリリース。
   * 打者は「いち、にの、さん」でタイミングを取れる
   */
  function pitcherWindup(ms, release) {
    const n = dom.pitcherChibi;
    if (n) {
      n.classList.remove('follow');
      n.style.setProperty('--wu', `${ms}ms`);
      restartAnim(n, 'windup');
    }
    batterLoad(ms);
    if (dom.root) dom.root.dataset.windup = '1';
    later(() => {
      if (dom.root) delete dom.root.dataset.windup;
      if (n) { n.classList.remove('windup'); restartAnim(n, 'follow'); later(() => n.classList.remove('follow'), 320); }
      release();
    }, ms);
  }

  function startFlight(pitch, finalLoc, ms, onArrive) {
    const start = now();
    const aimLoc = aimOf(pitch);
    flight = { pitch, start, arrival: start + ms, ms, aimLoc, finalLoc, swung: false, batInput: null, take: false, onArrive, done: false };
    play('pitch');
    if (dom.ball) { dom.ball.classList.remove('flying'); dom.ball.style.opacity = '1'; dom.ball.dataset.flightMs = String(ms); dom.ball.dataset.flightStart = String(Math.round(start)); }
    if (dom.ballShadow) { dom.ballShadow.classList.add('pitch'); dom.ballShadow.style.opacity = '0'; }
    // 捕手が構える: ユーザーの打席では真ん中（コースを教えない）、ユーザーの投球では狙いへ
    if (dom.mitt) { dom.mitt.classList.remove('move', 'pop'); mittAt(userBatting() ? { x: 0, y: 0.2 } : aimLoc); }
    batterStride(ms);
    // 見た目: 投げる腕の側から出て、遠くはゆっくり・近づくほど速く大きく（到達時刻は同じ）。変化球は終盤に曲がる
    const lefty = !!dom.pitcherChibi?.classList.contains('lefty');
    const relX = PITCHER_X + (lefty ? 14 : -14), relY = PITCHER_Y - 8;
    const fbFamily = pitch.type === 'fastball' || !!PITCH_TYPES[pitch.type]?.fastballFamily;
    const brkExp = fbFamily ? 2.2 : 3.2;
    const spin = reduceMotion() ? 0 : (fbFamily ? 900 : 620) * (lefty ? -1 : 1);
    const ghostDef = userBatting() && batAssist().ghost ? { at: 0, alpha: 1 } : diff.ghost; // 打撃アシスト 2 以上: 着弾点を最初から
    const ghostOn = !!ghostDef && userBatting();
    if (userBatting()) {
      // ロックオン（打撃アシスト 2 以上）: リリース後、カーソルが到達点へ少しずつ寄る。変化球は弱め
      const L = batAssist().lock;
      const fbFam = pitch.type === 'fastball' || !!PITCH_TYPES[pitch.type]?.fastballFamily;
      flight.lock = L > 0 ? L * (fbFam ? 1 : LOCK_BREAKING_K) : 0;
    }
    if (dom.ghost) {
      dom.ghost.classList.remove('show');
      dom.ghost.style.opacity = '0';
      if (ghostOn) {
        const g = locToPx(finalLoc);
        dom.ghost.style.left = `${g.left + BALL_HALF}px`;
        dom.ghost.style.top = `${g.top + BALL_HALF}px`;
      }
    }
    const step = () => {
      if (destroyed || !flight) return;
      const t = clamp((now() - flight.start) / ms, 0, 1);
      const sx = relX, sy = relY;
      const tgt = locToPx(flight.aimLoc);
      const fin = locToPx(flight.finalLoc);
      // 遠近: 進み方 pp と大きさ（1/距離）。直線的に狙いへ向かい、終盤に変化で最終位置へ寄せる
      const near = (1 / (3 - 2 * t) - 1 / 3) * 1.5; // 0→1、終盤に急に近づく
      const pp = 0.6 * t + 0.4 * near;
      const brk = Math.pow(t, brkExp);
      const left = (sx - BALL_HALF) + (tgt.left - (sx - BALL_HALF)) * pp + (fin.left - tgt.left) * brk;
      const top = (sy - BALL_HALF) + (tgt.top - (sy - BALL_HALF)) * pp + (fin.top - tgt.top) * brk;
      if (dom.ball) {
        dom.ball.style.left = `${left.toFixed(1)}px`;
        dom.ball.style.top = `${top.toFixed(1)}px`;
        dom.ball.style.transform = `scale(${(0.3 + 0.7 * near).toFixed(3)}) rotate(${(spin * t).toFixed(0)}deg)`;
      }
      // 捕手は変化を見てミットを寄せる（到達の直前だけ。コースの先読みにならない）
      if (!flight.mittMoved && t >= 0.82 && dom.mitt) {
        flight.mittMoved = true;
        dom.mitt.classList.add('move');
        mittAt(flight.finalLoc);
      }
      // 着弾点マーカー（難易度で表示の早さ・濃さが変わる）
      if (ghostOn && dom.ghost && t >= ghostDef.at) {
        const k = clamp((t - ghostDef.at) / 0.12, 0, 1);
        dom.ghost.classList.add('show');
        dom.ghost.style.opacity = (ghostDef.alpha * k).toFixed(2);
      }
      // 地面に落ちる影（パワプロ風）: ボールと影の縦の差で高さを読む
      if (dom.ballShadow) {
        const sy = SHADOW_START_Y + (SHADOW_END_Y - SHADOW_START_Y) * pp;
        dom.ballShadow.style.left = `${(left + BALL_HALF).toFixed(1)}px`;
        dom.ballShadow.style.top = `${sy.toFixed(1)}px`;
        dom.ballShadow.style.transform = `scale(${(0.4 + 0.8 * near).toFixed(3)})`;
        dom.ballShadow.style.opacity = (0.35 + 0.65 * t).toFixed(2);
      }
      if (t < 1) {
        rafId = requestAnimationFrame(step);
      } else {
        rafId = 0;
        if (!flight.done) { flight.done = true; flight.onArrive(); }
      }
    };
    rafId = requestAnimationFrame(step);
  }

  /** CPU 投球（ユーザー打撃）。take=true は Enter による明示的見送り */
  function startCpuPitch(take) {
    if (phase !== 'ready' || subsMenu) return;
    cancel(autoPitchTimer);
    autoPitchTimer = 0;
    phase = 'pitching';
    let pitch = engine.choosePitch(state, rng);
    let finalLoc = null;
    // 到達位置を先に確定させ（pitchContact は pitch.loc を優先）、アニメとゴーストを一致させる
    if (typeof engine.pitchLocation === 'function') {
      try {
        const loc = engine.pitchLocation(state, pitch, rng);
        if (validLoc(loc)) { pitch = { ...pitch, loc }; finalLoc = { x: Number(loc.x), y: Number(loc.y) }; }
      } catch (e) { /* fall back */ }
    }
    const pitcher = engine.getPitcher(state);
    const ms = flightMsFor(pitcher, pitch.type);
    const kmh = pitchKmh(pitcher, pitch.type, {pitch:pitch.loc});
    pitchOfAtBat++;
    let line = null;
    try { line = talk.prePitch(talkCtx({ firstPitch: pitchOfAtBat === 1 })); } catch (e) { console.warn(e); }
    if (line) tickerText = line;
    render();
    const stealing = !!steal;
    pitcherWindup(WINDUP_PITCH_MS, () => {
      if (phase !== 'pitching' || destroyed) return;
      if (stealing && steal) { showStealRunner('run'); tickerText = `${tickerText ? `${tickerText} ` : ''}ランナー走った！`; render(); }
      releaseCpuPitch(pitch, finalLoc, ms, kmh, take);
    });
  }

  /** CPU 投手のリリース → 投球アニメ（ユーザー打撃） */
  function releaseCpuPitch(pitch, finalLoc, ms, kmh, take) {
    startFlight(pitch, finalLoc || predictLoc(pitch), ms, () => {
      // 到着後 TAKE_GRACE_MS までスイングを受け付ける
      later(() => {
        if (phase !== 'pitching' || !flight) return;
        if (flight.swung) return;
        // ゾーンに指を置いたまま（タップでスイングの途中）なら少しだけ見送り判定を待つ
        if (flight.hold && now() - flight.hold < TAP_HOLD_MS) {
          flight.takeDue = true;
          const f = flight;
          later(() => { if (phase === 'pitching' && flight === f && !f.swung) { f.hold = 0; finishPitch(pitch, null); } }, TAP_HOLD_MS);
          return;
        }
        finishPitch(pitch, null);
      }, TAKE_GRACE_MS);
    });
    flight.take = !!take;
    flight.kmh = kmh;
  }

  /** スイング。at = 入力の時刻（タップの指が触れた時刻。省略時は今） */
  function userSwing(mode, at) {
    if (phase !== 'pitching' || !flight || flight.swung || flight.take) return;
    const t = Number.isFinite(at) ? Math.min(at, now()) : now();
    if (t > flight.arrival + TAKE_GRACE_MS) return;
    flight.swung = true;
    if (mode === 'bunt') buntPoke();
    else {
      if (buntStance) { buntStance = false; setBuntPose(false); }
      if (mode === 'power') powerFlashUntil = now() + POWER_FLASH_MS;
      play('swing');
      swingAnim(mode);
    }
    const A = batAssist();
    const timing = clamp((t - flight.arrival) / (diff.timing * A.timing * readFactor(guess,flight.pitch.type)), -1, 1);
    let pos = { x: Math.round(cursor.x * 100) / 100, y: Math.round(cursor.y * 100) / 100 };
    // 打撃アシストのカーソル拡大: batInput.assist で伝える。エンジンが対応していない（engine.BAT_ASSIST が無い）間は、
    // pos を投球の到達点へ 1/cursorScale に寄せて同じ判定を再現する（楕円の正規化距離 |loc−pos|/r が cursorScale 倍のカーソルと一致）
    if (A.cursor > 1 && !engine.BAT_ASSIST && validLoc(flight.finalLoc)) {
      const L = flight.finalLoc;
      pos = { x: Math.round((L.x + (pos.x - L.x) / A.cursor) * 100) / 100, y: Math.round((L.y + (pos.y - L.y) / A.cursor) * 100) / 100 };
    }
    const batInput = { mode, pos, timing, zone: nearestCell(pos), assist: { cursorScale: A.cursor, timingScale: A.timing, level: assistLevel() } };
    if (dom.root) dom.root.dataset.dbgSwing = JSON.stringify({ timing: Math.round(timing * 100) / 100, pos, cur: { x: Math.round(cursor.x * 100) / 100, y: Math.round(cursor.y * 100) / 100 }, loc: flight.finalLoc && { x: Math.round(flight.finalLoc.x * 100) / 100, y: Math.round(flight.finalLoc.y * 100) / 100 } });
    render();
    const pitch = flight.pitch;
    const wait = Math.max(0, flight.arrival - t);
    later(() => { if (phase === 'pitching') finishPitch(pitch, batInput); }, wait);
  }

  /*
   * ---------- ユーザーの投球（pitchMode 'manual'） ----------
   * 参考にした仕組み（プロ野球スピリッツ / プロスピA の投球。名称・見た目・数値は本作のオリジナル）:
   *  - 球種は投手の持ち球から選ぶ。ボタンに球種・変化の強さ（ランク）・球速の目安が出る。プロスピA はスライドで狙いを動かし、
   *    制球（コントロール）が高いほど狙いどおりに行く。
   *  - リリースは「縮む円が目標の円に重なった瞬間」にタップ: ぴったり = ベストピッチ（球の威力が上がり打たれにくい）、
   *    少しずれ = ナイスピッチ、大きくずれ = 失投（狙いから大きく外れ甘く入る）。据え置き版はボタンで投球・リリース。
   *  - 本作: ベスト / グッド / ふつう / ミスの 4 段階（GRADES）。制球のばらつき ×0.5/×0.75/×1/×1.4、球速 +2/+1/0/−3 km/h、
   *    ミスは失投率を上乗せ（pitchInput.grade / nice もエンジンへ渡す）。2 回目を押さなければ「ふつう」。
   *  出典: https://game8.jp/prospi_a/36270 （プロスピA 投球のコツ） / https://gameranbu.jp/prospi2019/67ef7aba9d3b03c1b7a2 （プロスピ2019 操作方法）
   */
  /** 標準正規乱数（Box–Muller） */
  function gauss() {
    let u = 0, v = 0;
    while (u === 0) u = rng();
    while (v === 0) v = rng();
    return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
  }

  /**
   * 投球のタイミング判定を反映した到達位置（pitchContact に pitchInput.loc として渡す）。
   * engine.pitchLocation（制球のばらつき・失投・死球・暴投・球速）を基に、狙い＋変化からのずれを grade.spread 倍、
   * 球速を grade.kmh 加減。ベストは失投を一定確率で引き直し、ミスは失投（狙いが真ん中へ寄り変化が半分）の確率を上乗せ。
   * エンジンが pitchInput.grade を直接扱うようになっても、loc を渡す限り二重には効かない。
   */
  function gradedLocation(pitchInput, grade) {
    const g = GRADES[grade] || GRADES.normal;
    const pitcher = engine.getPitcher(state);
    let loc = null;
    try { loc = engine.pitchLocation(state, pitchInput, rng); } catch (e) { loc = null; }
    if (!validLoc(loc)) return null;
    if (loc.mistake && g.mistake < 0 && rng() < -g.mistake) {
      try { const l2 = engine.pitchLocation(state, pitchInput, rng); if (validLoc(l2)) loc = l2; } catch (e) { /* keep */ }
    }
    loc = { ...loc };
    const a = aimOf(pitchInput);
    const b = breakOf(pitchInput.type, pitcher);
    if (!loc.mistake && !loc.intentional) {
      const ex = a.x + b.dx, ey = a.y + b.dy;
      loc.x = ex + (Number(loc.x) - ex) * g.spread;
      loc.y = ey + (Number(loc.y) - ey) * g.spread;
      if (g.mistake > 0 && rng() < g.mistake) {
        const T = engine.TUNING || {};
        const aimK = T.mistakeAim ?? 0.25, drift = T.mistakeDrift ?? 0.3, brk = T.mistakeBreak ?? 0.5;
        loc.x = a.x * aimK + gauss() * drift + b.dx * brk;
        loc.y = a.y * aimK + gauss() * drift + b.dy * brk;
        loc.mistake = true;
        delete loc.hbp;
      }
    }
    loc.x = clamp(loc.x, -3, 3);
    loc.y = clamp(loc.y, -3, 3);
    loc.inZone = Math.abs(loc.x) <= 1.5 && Math.abs(loc.y) <= 1.5;
    const k0 = Number(loc.kmh) > 60 ? Number(loc.kmh) : estKmh(pitcher, pitchInput.type);
    loc.kmh = Math.round(k0 + g.kmh);
    return loc;
  }

  /** ユーザー投球（pitchMode 'manual'）。grade = タイミング判定（'best'|'good'|'normal'|'miss'） */
  function userThrow(grade = 'normal') {
    if (phase !== 'ready' || userBatting() || (pitchStep !== 'aim' && pitchStep !== 'windup')) return;
    const list = userPitches();
    const type = list[pitchIdx]?.type || 'fastball';
    const pos = { x: Math.round(aim.x * 100) / 100, y: Math.round(aim.y * 100) / 100 };
    const zone = nearestCell(pos);
    const pitchInput = { type, pos, zone, grade };
    if (grade === 'best' || grade === 'good') pitchInput.nice = true;
    // 旧エンジン（pos 未対応）でもゾーン外への狙いが反映されるよう、最寄りセルからのずれを offset で渡す
    if (!enginePos()) pitchInput.offset = { x: pos.x - (zone.x - 1), y: pos.y - (zone.y - 1) };
    const loc0 = gradedLocation(pitchInput, grade);
    if (loc0) pitchInput.loc = loc0;
    const batInput = engine.chooseSwing(state, pitchInput, rng) || null;
    pitchStep = 'aim';
    phase = 'pitching';
    const prev = state;
    const pitcher = engine.getPitcher(prev);
    const res = engine.pitchContact(state, pitchInput, batInput, rng);
    const evLoc = res?.event?.pitch?.loc ?? res?.event?.location;
    const loc = validLoc(evLoc) ? { x: Number(evLoc.x), y: Number(evLoc.y) } : loc0 ? { x: loc0.x, y: loc0.y } : predictLoc(pitchInput);
    const kmh = Number(res?.event?.pitch?.kmh) > 60 ? Math.round(Number(res.event.pitch.kmh)) : (loc0?.kmh ?? estKmh(pitcher, type));
    const ms = flightMsFor(pitcher, type, kmh);
    lastGrade = grade;
    pitchOfAtBat++;
    tickerText = `${pitcher?.name ?? '投手'}、${list[pitchIdx]?.name ?? ''}を投げた！${grade === 'best' ? ' ベストピッチ！' : grade === 'miss' ? ' あっ、甘い！' : ''}`;
    render();
    // CPU 打者もキー入力と同じスイング（バットがゾーンを横切る瞬間 = 到達時）
    if (batInput?.mode === 'bunt') setBuntPose(true); // CPU のバントは構えから見せる
    else if (batInput) {
      later(() => { if (phase === 'pitching') { play('swing'); swingAnim(batInput.mode); } }, Math.max(0, ms - SWING_CONTACT_MS));
    }
    startFlight(pitchInput, loc, ms, () => { if (!batInput) batterTake(loc); handleContact(prev, res); });
    flight.kmh = kmh;
    flight.grade = grade;
  }

  /** CPU がユーザーの投手で投げる（自分で投げない試合形式）。CPU 打者は chooseSwing でスイング */
  function cpuThrow() {
    if (phase !== 'ready' || subsMenu || userBatting()) return;
    cancel(autoPitchTimer);
    autoPitchTimer = 0;
    const pitchInput = engine.choosePitch(state, rng);
    if (!pitchInput) return;
    const batInput = engine.chooseSwing(state, pitchInput, rng) || null;
    phase = 'pitching';
    const prev = state;
    const res = engine.pitchContact(state, pitchInput, batInput, rng);
    const evLoc = res?.event?.pitch?.loc ?? res?.event?.location;
    const loc = validLoc(evLoc) ? { x: Number(evLoc.x), y: Number(evLoc.y) } : predictLoc(pitchInput);
    const pitcher = engine.getPitcher(prev);
    const ms = flightMsFor(pitcher, pitchInput.type);
    const kmh = pitchKmh(pitcher, pitchInput.type, res?.event);
    pitchOfAtBat++;
    let line = null;
    try { line = talk.prePitch(talkCtx({ firstPitch: pitchOfAtBat === 1 })); } catch (e) { console.warn(e); }
    if (line) tickerText = line;
    render();
    if (batInput?.mode === 'bunt') setBuntPose(true);
    pitcherWindup(WINDUP_AUTO_MS, () => {
      if (phase !== 'pitching' || destroyed) return;
      if (batInput && batInput.mode !== 'bunt') {
        later(() => { if (phase === 'pitching') { play('swing'); swingAnim(batInput.mode); } }, Math.max(0, ms - SWING_CONTACT_MS));
      }
      startFlight(pitchInput, loc, ms, () => { if (!batInput) batterTake(loc); handleContact(prev, res); });
      flight.kmh = kmh;
    });
  }

  function finishPitch(pitch, batInput) {
    if (phase !== 'pitching') return;
    const prev = state;
    const res = engine.pitchContact(state, pitch, batInput, rng);
    const evLoc = res?.event?.pitch?.loc ?? res?.event?.location;
    if (!batInput) batterTake(validLoc(evLoc) ? evLoc : flight?.finalLoc);
    if (validLoc(evLoc) && dom.ball) {
      const px = locToPx({ x: Number(evLoc.x), y: Number(evLoc.y) });
      dom.ball.style.left = `${px.left}px`;
      dom.ball.style.top = `${px.top}px`;
    }
    handleContact(prev, res);
  }

  /** pitchContact の結果を振り分け: 打球（本塁打以外）は守備ビューへ、それ以外は即結果表示 */
  function handleContact(prev, res) {
    if (destroyed) return;
    showPitchInfo(prev, res?.event);
    guess = null;
    if (res?.ball && !res.ball.isHomeRun && res.state?.pending) {
      // 守備の操作: ユーザーの守備中は fieldMode（auto = 即解決 / assist・manual = 守備ビュー）。
      // ユーザーの攻撃中は CPU 守備。watchPlays で CPU 守備ビュー（早送り・スキップ可）を見せるか決める
      const userFieldingNow = battingSide(prev) !== (prev.userSide || 'away');
      bumpDebug('inplay');
      if (userFieldingNow) {
        if (fieldMode() !== 'auto') startInPlay(prev, res);
        else autoInPlay(prev, res);
        return;
      }
      const watch = watchPlays();
      if (watch === 'all') {
        let af = null;
        try { af = engine.autoField(res.state, res.ball, rng); } catch (e) { console.warn(e); }
        startInPlay(prev, res, af);
        return;
      }
      if (watch === 'big') {
        let af = null;
        try { af = engine.autoField(res.state, res.ball, rng); } catch (e) { console.warn(e); }
        const big = !af || isWatchWorthy(res.state, res.ball, af);
        if (DEBUG_PLAYS) (window.__dokiWatch ||= []).push({ big, type: res.ball.type, intended: res.ball.intendedOutcome });
        if (big) startInPlay(prev, res, af);
        else autoInPlay(prev, res, af);
        return;
      }
      autoInPlay(prev, res);
    } else applyResult(prev, res);
  }

  /**
   * watchPlays='big' の判定: CPU 守備の結果 f（autoField）を previewPlay で見て、
   * 長打・失策・併殺・犠飛・野選、走者が進むプレー、際どいプレー（走者と送球の到達差 < BIG_CLOSE_S）なら true
   */
  function isWatchWorthy(st, ball, f) {
    if (typeof engine.previewPlay !== 'function') return true;
    let pv = null;
    try { pv = engine.previewPlay(st, ball, f); } catch (e) { console.warn(e); }
    if (!pv) return true;
    if (f?.error || ['error', 'double_play', 'sac_fly', 'fielders_choice', 'sac_bunt', 'hr'].includes(pv.kind)) return true;
    if (pv.kind === 'hit' && pv.bases >= 2) return true;
    const rs = Array.isArray(pv.runners) ? pv.runners : [];
    if (rs.some((r) => !r.isBatter && r.target > r.from)) return true;
    const near = (a, b) => Number.isFinite(Number(a)) && Number.isFinite(Number(b)) && Math.abs(Number(a) - Number(b)) < BIG_CLOSE_S;
    if (pv.tgt && rs.some((r) => r.target === pv.tgt && r.target > r.from && !(pv.caught && r.isBatter) && near(r.arr?.[pv.tgt], pv.arrive))) return true;
    if (pv.relay && rs.some((r) => r.isBatter && near(r.arr?.[1], pv.relay.arrive))) return true;
    return false;
  }

  /** 検証用カウンタ（.game の data-dbg-inplay / data-dbg-resolves。打球 1 つにつき resolveBattedBall 1 回） */
  function bumpDebug(k) {
    if (!dom.root) return;
    const key = `dbg${k[0].toUpperCase()}${k.slice(1)}`;
    dom.root.dataset[key] = String((Number(dom.root.dataset[key]) || 0) + 1);
  }

  // ---------- 打球 → CPU 守備で即解決（試合画面で打球の飛行を見せる） ----------
  function autoInPlay(prev, res, pre = null) {
    if (rafId) { cancelAnimationFrame(rafId); rafId = 0; }
    phase = 'inplay';
    const wasUserBatting = battingSide(prev) === (prev.userSide || 'away');
    const batter = engine.getBatter(prev);
    const ball = res.ball;
    let out = null;
    for (let i = 0; i < 3 && !out; i++) {
      // pre: watchPlays='big' で判定に使った CPU 守備の結果（1 回目はそれで解決する）
      try { out = engine.resolveBattedBall(res.state, ball, (i === 0 && pre) || engine.autoField(res.state, ball, rng), rng); } catch (e) { console.warn(e); }
    }
    if (out) bumpDebug('resolves');
    if (!out) { console.error('resolveBattedBall failed'); out = { state: { ...res.state, pending: null }, event: { kind: 'out', text: 'アウト', runs: 0 } }; }
    state = res.state;
    if (dom.ghost) { dom.ghost.classList.remove('show'); dom.ghost.style.opacity = '0'; }
    const c = wasUserBatting && dom.cursor
      ? { x: ZONE_CX + cursor.x * CELL, y: ZONE_CY + cursor.y * CELL }
      : ballCenter();
    const stop = contactFeedback(res.event, ball, c.x, c.y);
    batterRunOut();
    if (!ball?.isFoul) later(() => umpSignal('fair'), 160);
    let line = null;
    try { line = talk.contact(talkCtx({ event: res.event, ball }, prev)); } catch (e) { console.warn(e); }
    tickerText = line || `${batter?.name ?? ''}、${res.event?.bunt ? 'バント！' : '打った！'}`;
    render();
    const go = () => {
      const ms = animateInPlay(ball, out.event, c);
      later(() => applyResult(prev, out, { fromField: true, wasUserBatting }), ms);
    };
    if (stop) later(go, stop); else go();
  }

  /** フィールド座標（m。本塁 0,0、+y センター、+x 一塁側）→ 試合画面（捕手視点）のステージ座標 */
  function fieldToStage(p) {
    const X = Number(p?.x) || 0;
    const Y = clamp(Number(p?.y) || 0, 0, 140);
    const k = Y / 122;
    return {
      x: clamp(PLATE_X + X * 7 * (1 - 0.55 * Math.min(k, 1.1)), 16, 1264),
      y: clamp(PLATE_Y - 380 * Math.pow(k, 0.75), 214, PLATE_Y),
    };
  }

  /** 打球の飛行（ゴロは地を這い、フライは山なり）と落下点マーカー。所要時間（ms）を返す */
  function animateInPlay(ball, event, from) {
    if (!dom.ball) return HIT_FLY_MS;
    const type = ball?.type || 'grounder';
    const target = type === 'grounder' ? (event?.fielding?.fieldedAt || ball?.landing) : (ball?.landing || event?.fielding?.fieldedAt);
    const to = fieldToStage(target || { x: (Number(ball?.dirDeg) || 0) * 0.6, y: 40 });
    const s0 = from || ballCenter();
    const arc = { grounder: 14, liner: 70, fly: 230, popup: 300 }[type] ?? 120;
    const ms = { grounder: 700, liner: 760, fly: 1050, popup: 1000 }[type] ?? HIT_FLY_MS;
    const depth = clamp((Number(target?.y) || 0) / 122, 0, 1.1);
    const endScale = clamp(1 - 0.6 * depth, 0.35, 1);
    if (dom.landMark) {
      dom.landMark.style.left = `${to.x.toFixed(1)}px`;
      dom.landMark.style.top = `${to.y.toFixed(1)}px`;
      dom.landMark.style.transform = `translate(-50%,-50%) scale(${(0.5 + 0.5 * endScale).toFixed(2)})`;
      dom.landMark.classList.toggle('is-ground', type === 'grounder');
      restartAnim(dom.landMark, 'show');
    }
    const start = now();
    const node = dom.ball, shadow = dom.ballShadow;
    node.classList.add('flying');
    node.style.opacity = '1';
    if (shadow) { shadow.classList.add('pitch'); shadow.style.opacity = '0.8'; }
    if (hitRaf) cancelAnimationFrame(hitRaf);
    const grounder = type === 'grounder';
    const heightScale = ball?.hangTime > 0 ? clamp(ball.hangTime / 3.4, .68, 1.25) : 1;
    const spin = (ball?.dirDeg < 0 ? -1 : 1) * (grounder ? 1180 : 670);
    const step = () => {
      if (destroyed) return;
      const t = clamp((now() - start) / ms, 0, 1);
      const e = type === 'grounder' ? 1 - Math.pow(1 - t, 1.6) : t;
      const gx = s0.x + (to.x - s0.x) * e;
      const gy = s0.y + (to.y - s0.y) * e;
      // Follow the simulated height; a grounder loses energy after each contact.
      const flight = grounder ? Math.min(ms / 1000, ball?.endTime || 1) : ball?.hangTime;
      const z = ball?.path?.length && flight > 0 ? engine.ballPositionAt(ball, t * flight).z : null;
      const peak = Math.max(1, 0.5 + 9.81 * (flight || 0) ** 2 / 8);
      const h = z == null ? arc * 4 * t * (1 - t) :
        grounder ? arc * z * (1 - t) : arc * heightScale * Math.max(0, z - (1-t)) / peak;
      const sc = 1 + (endScale - 1) * e;
      node.style.left = `${(gx - BALL_HALF).toFixed(1)}px`;
      node.style.top = `${(gy - h * sc - BALL_HALF).toFixed(1)}px`;
      node.style.transform = `scale(${sc.toFixed(3)}) rotate(${(spin * e).toFixed(1)}deg)`;
      if (shadow) {
        shadow.style.left = `${gx.toFixed(1)}px`;
        shadow.style.top = `${gy.toFixed(1)}px`;
        shadow.style.opacity = String(.22 + .68 / (1 + h / 55));
        shadow.style.transform = `scale(${(sc * (1 + Math.min(.8, h/155))).toFixed(3)})`;
      }
      if (t < 1) hitRaf = requestAnimationFrame(step);
      else hitRaf = 0;
    };
    hitRaf = requestAnimationFrame(step);
    return ms + 120;
  }

  // ---------- 打球 → 守備ビュー ----------
  function startInPlay(prev, res, forced = null) {
    if (rafId) { cancelAnimationFrame(rafId); rafId = 0; }
    phase = 'fielding';
    state = res.state;
    const wasUserBatting = battingSide(prev) === (prev.userSide || 'away');
    const batter = engine.getBatter(prev);
    if (dom.ghost) { dom.ghost.classList.remove('show'); dom.ghost.style.opacity = '0'; }
    const c = wasUserBatting && dom.cursor
      ? { x: ZONE_CX + cursor.x * CELL, y: ZONE_CY + cursor.y * CELL }
      : ballCenter();
    contactFeedback(res.event, res.ball, c.x, c.y);
    if (!res.ball?.isFoul) later(() => { if (phase === 'fielding') umpSignal('fair'); }, 120);
    tickerText = `${batter?.name ?? ''}、${res.event?.bunt ? 'バント！' : '打った！'}`;
    render();
    later(() => openFieldView(prev, res.ball, wasUserBatting, forced), FIELD_OPEN_MS);
  }

  function buildFielders(side) {
    const team = state.teams[side];
    return engine.lineupView(state, side).map((l) => {
      const p = l.player || {};
      let eng = null; // エンジンの守備パラメータ（守備ビューの捕球判定をエンジンと揃える）
      try { if (typeof engine.fielderParams === 'function' && l.player) eng = engine.fielderParams(l.player, l.pos); } catch (e) { /* ignore */ }
      return { id: l.id, name: l.name, pos: l.pos, speed: p.speed, fielding: p.fielding, arm: p.arm, catching: p.catching, color: team.color, eng };
    });
  }

  function openFieldView(prev, ball, wasUserBatting, forced = null) {
    if (destroyed || phase !== 'fielding') return;
    resetBall();
    const fSide = fieldingSide();
    const bSide = battingSide();
    const batter = engine.getBatter(state);
    const userFielding = fSide === userSide();
    let done = false;
    const onDone = (result) => {
      if (done) return;
      done = true;
      // onDone は守備ビューのフレーム処理中に呼ばれるので、破棄は次のタスクで行う
      later(() => finishInPlay(prev, ball, result, wasUserBatting), 0);
    };
    try {
      fieldView = createFieldingView(dom.root, {
        state, ball, side: fSide, userControlled: userFielding,
        fielders: buildFielders(fSide),
        mode: userFielding ? fieldMode() : 'cpu',          // 'assist' | 'manual' | 'cpu'
        forced: userFielding ? null : forced,              // CPU 守備はエンジンの守備結果どおりに見せる
        timeScale: userFielding ? 1 : CPU_FIELD_SPEED,     // CPU 守備ビューは早送り
        tapToSkip: !userFielding,
        runners: engine.summary(state).runners,
        batterSpeed: batter?.speed,
        positions: engine.DEFAULT_POSITIONS, field: engine.FIELD,
        runnerColor: state.teams[bSide]?.color,
        batterId: batter?.id, batterName: batter?.name,
        sound: ctx.sound,
        // 守備ビューの走者・アウト／セーフの表示を最終判定（resolveBattedBall）と一致させる
        previewPlay: typeof engine.previewPlay === 'function' ? (f) => engine.previewPlay(state, ball, f) : null,
        throwTime: typeof engine.throwTimeFor === 'function' ? (id, from, base) => engine.throwTimeFor(state, id, from, base) : null,
        suggestThrow: typeof engine.suggestThrow === 'function' ? (f) => engine.suggestThrow(state, ball, f) : null,
        onDone,
      });
      fieldView.start();
    } catch (e) {
      console.error(e);
      fieldView = null;
      finishInPlay(prev, ball, null, wasUserBatting);
    }
  }

  function finishInPlay(prev, ball, result, wasUserBatting) {
    if (destroyed) return;
    // resolveBattedBall は打球 1 つにつき 1 回だけ（pending が無い・別の打球なら何もしない）
    if (!state.pending || (state.pending.ballId && ball?.id && state.pending.ballId !== ball.id)) {
      if (fieldView) { try { fieldView.destroy(); } catch (e) { /* ignore */ } fieldView = null; }
      return;
    }
    let res = null;
    try {
      res = engine.resolveBattedBall(state, ball, result ?? engine.autoField(state, ball, rng), rng);
    } catch (e) {
      // ユーザー守備の結果が不正な場合は CPU 守備で処理
      console.warn(e);
      res = engine.resolveBattedBall(state, ball, engine.autoField(state, ball, rng), rng);
    }
    bumpDebug('resolves');
    if (DEBUG_PLAYS && res) {
      let pv = null;
      try { pv = result && engine.previewPlay ? engine.previewPlay(state, ball, result) : null; } catch (e) { /* ignore */ }
      (window.__dokiPlays ||= []).push({ intended: ball.intendedOutcome, type: ball.type, viewCaught: result?.caughtInAir ?? null,
        throwTo: result?.throwTo ?? null, preview: pv?.kind ?? null, kind: res.event.kind, bases: res.event.bases, user: !wasUserBatting });
    }
    if (fieldView) { try { fieldView.destroy(); } catch (e) { /* ignore */ } fieldView = null; }
    applyResult(prev, res, { fromField: true, wasUserBatting });
  }

  // ---------- batted-ball / swing feedback (purely visual) ----------
  function ballCenter() {
    const l = parseFloat(dom.ball?.style.left), t = parseFloat(dom.ball?.style.top);
    return Number.isFinite(l) && Number.isFinite(t) ? { x: l + BALL_HALF, y: t + BALL_HALF } : { x: PLATE_X, y: PLATE_Y };
  }

  function restartAnim(node, cls) {
    if (!node) return;
    node.classList.remove(cls);
    void node.offsetWidth; // reflow して再生し直す
    node.classList.add(cls);
  }

  /**
   * 当たりの質ごとの手応え: 打球音・擬音テロップ・火花。真芯はヒットストップ（全体を一瞬止める）と白フラッシュ。
   * 打球を動かし始めるまでの待ち（ms、ヒットストップ分）を返す
   */
  function contactFeedback(event, ball, x, y) {
    const tier = event?.contactTier;
    const foul = event?.kind === 'foul' || !!ball?.isFoul;
    let level, word, snd;
    if (foul) { level = 'foul'; word = 'ファウル'; snd = 'hit_foul'; }
    else if (tier === 'shin2') { level = 'core'; word = 'カキーン！'; snd = 'hit_core'; }
    else if (tier === 'shin') { level = 'good'; word = 'カキン！'; snd = 'hit_good'; }
    else { level = 'weak'; word = (ball?.type === 'grounder' || event?.bunt) ? 'ボテッ' : 'コン'; snd = 'hit_weak'; }
    // 球威で詰まらせた（engine の event.jammed）: 守備側がユーザーなら「詰まらせた！」、打者がユーザーなら「詰まった…」
    if (event?.jammed && !foul) {
      const userPitched = state && battingSide() !== userSide();
      word = userPitched ? '詰まらせた！' : '詰まった…';
      level = 'weak';
    }
    play(snd);
    mittHide();
    if (dom.spark) {
      dom.spark.classList.remove('big', 'mid', 'small');
      dom.spark.classList.add(level === 'core' ? 'big' : level === 'good' ? 'mid' : 'small');
    }
    sparkAt(x, y);
    if (dom.shin) {
      dom.shin.textContent = word;
      dom.shin.className = `shin-flash tier-${level}`;
      dom.shin.style.left = `${x}px`;
      dom.shin.style.top = `${y}px`;
      restartAnim(dom.shin, 'go');
    }
    if (level !== 'core') return 0;
    // 真芯: ヒットストップ（CSS アニメ・スイングを HITSTOP_MS だけ止める）+ 白フラッシュ
    restartAnim(dom.impact, 'go');
    const running = swingAnims.filter((a) => a.playState === 'running');
    running.forEach((a) => { try { a.pause(); } catch (e) { /* ignore */ } });
    dom.root?.classList.add('hitstop');
    later(() => {
      dom.root?.classList.remove('hitstop');
      running.forEach((a) => { try { a.play(); } catch (e) { /* ignore */ } });
    }, HITSTOP_MS);
    duckMusic(900);
    return HITSTOP_MS;
  }

  function sparkAt(x, y) {
    if (!dom.spark) return;
    dom.spark.style.left = `${x}px`;
    dom.spark.style.top = `${y}px`;
    restartAnim(dom.spark, 'go');
  }

  function animateBattedBall(event) {
    if (!dom.ball) return;
    const o = event.kind === 'hr' ? 'hr' : 'foul';
    const s0 = ballCenter();
    let tx = event.kind === 'hr' && event.ball ? clamp(640 + Number(event.ball.dirDeg || 0) * 9, 300, 980) : hitDirX(event.text);
    let ty, arc, endScale, ms = HIT_FLY_MS;
    if (o === 'hr') { tx = clamp(tx, 380, 900); ty = -70; arc = 220; endScale = 0.3; ms = 900; } else {
      tx = Math.random() < 0.5 ? -60 : 1340; ty = 140 + Math.random() * 120; arc = 150; endScale = 0.6;
    }
    const start = now();
    const ball = dom.ball, shadow = dom.ballShadow;
    ball.classList.add('flying');
    ball.style.opacity = '1';
    let shook = false;
    if (shadow) shadow.style.opacity = '0';
    if (hitRaf) cancelAnimationFrame(hitRaf);
    const step = () => {
      if (destroyed) return;
      const t = clamp((now() - start) / ms, 0, 1);
      const e = 1 - Math.pow(1 - t, 2);
      const gx = s0.x + (tx - s0.x) * e;
      const gy = s0.y + (ty - s0.y) * e;
      const y = gy - arc * 4 * t * (1 - t);
      const sc = 1 + (endScale - 1) * e;
      ball.style.left = `${(gx - BALL_HALF).toFixed(1)}px`;
      ball.style.top = `${(y - BALL_HALF).toFixed(1)}px`;
      ball.style.transform = `scale(${sc.toFixed(3)})`;
      if (o === 'hr' && !shook && y < 200) { shook = true; restartAnim(dom.root, 'shake'); }
      if (t < 1) hitRaf = requestAnimationFrame(step);
      else { hitRaf = 0; ball.style.opacity = '0'; }
    };
    hitRaf = requestAnimationFrame(step);
  }

  /** 大きなプレー（BGM を下げて歓声・効果音を聞かせる） */
  function isBigPlay(event) {
    return event.kind === 'hr' || event.kind === 'double_play' || (event.kind === 'hit' && hitBases(event) >= 2)
      || (event.runs || 0) >= 2 || /サヨナラ/.test(event.text || '');
  }

  /** 結果に応じた効果音と演出 */
  function feedback(event, wasUserBatting, fromField) {
    const kind = event.kind;
    if (dom.ghost) { dom.ghost.classList.remove('show'); dom.ghost.style.opacity = '0'; }
    if (isBigPlay(event)) duckMusic(kind === 'hr' ? 3200 : 2000);
    if (CONTACT_KINDS.includes(kind)) {
      if (!fromField) {
        const c = wasUserBatting && dom.cursor
          ? { x: ZONE_CX + cursor.x * CELL, y: ZONE_CY + cursor.y * CELL }
          : ballCenter();
        const stop = contactFeedback(event, event.ball, c.x, c.y);
        if (kind === 'foul') umpCall('foul', 'foul', 200); // 「ファウルボール！」と同時に両手を上げる
        if (stop) later(() => animateBattedBall(event), stop); else animateBattedBall(event);
      }
      if (kind === 'hr' && fromField) play('homerun');
      // 本塁での際どいプレーは球審がアウト / セーフを示す（声はアウトのみ。OUT_KINDS は従来どおり「アウト」の声）
      const hp = fromField ? homePlay(event) : null;
      if (OUT_KINDS.includes(kind)) umpCall('out', hp, fromField ? 60 : 350);
      else if (hp) umpCall(hp === 'out' ? 'out' : null, hp, 60);
      if (kind === 'hit' || kind === 'hr' || kind === 'error' || event.runs > 0) later(() => play('cheer'), fromField ? 80 : 300);
      return;
    }
    if (kind === 'hbp') { mittHide(); play('hbp'); later(() => umpSignal('hbp'), 240); return; }
    if (kind === 'ibb') { play('ball'); return; }
    play('catch');
    mittPop();
    if (event.swing && wasUserBatting) restartAnim(dom.cursor, 'miss');
    // 球審: ボールは動かない。ストライクは右拳。見逃し三振は「ストライク」→「バッターアウト！」の声に合わせてパンチアウト
    if (kind === 'ball' || kind === 'walk') play('ball');
    else if (kind === 'strike') umpCall('strike', 'strike');
    else if (kind === 'strikeout') { umpCall('strike', 'strike'); umpCall('strikeout', event.swing ? null : 'k', 300); }
    if (event.runs > 0) later(() => play('cheer'), 300);
  }

  /** state.log に増えた交代イベント（CPU 采配・自動登板） */
  function takeNewSubs() {
    const log = state.log || [];
    const out = log.slice(logSeen).filter((e) => e && e.kind === 'sub');
    logSeen = log.length;
    return out;
  }

  function applyResult(prev, res, opts = {}) {
    if (destroyed) return;
    if (rafId) { cancelAnimationFrame(rafId); rafId = 0; }
    phase = 'resolve';
    const event = res?.event || { kind: 'ball', text: '' };
    const batterBefore = engine.getBatter(prev);
    const wasUserBatting = opts.wasUserBatting ?? (battingSide(prev) === (prev.userSide || 'away'));
    const prevSide = battingSide(prev);
    const prevLead = leadOf(prev, prevSide);
    state = res?.state || state;
    const chip = chipFor(event);
    if (chip && batterBefore) (atBatChips[batterBefore.id] ||= []).push(chip);
    // 実況: エンジンの事実（event.text）＋ 結果のあとの一言
    let line = null;
    if (chip || event.kind === 'hbp' || event.kind === 'ibb') {
      try {
        const pid = engine.getPitcher(prev)?.id;
        line = talk.result(talkCtx({
          event, prevLead, lead: leadOf(state, prevSide), over: engine.isGameOver(state),
          halfChanged: battingSide(state) !== prevSide, stats: state.stats?.[batterBefore?.id] || {},
          pitcherK: state.stats?.[pid]?.k ?? 0, outs: state.outs ?? 0,
        }, prev));
      } catch (e) { console.warn(e); }
    }
    const fact = event.text || overlayFor(event);
    tickerText = line ? `${fact ? `${fact}　` : ''}${line}` : fact;
    if (event.wildPitch && !/暴投/.test(tickerText)) tickerText += `${tickerText ? '　' : ''}暴投！ランナー進塁`;
    lastResultAt = now();
    lastEventSide = prevSide;
    const subs = takeNewSubs();

    render();
    feedback(event, wasUserBatting, !!opts.fromField);
    if (event.kind !== 'hr' || opts.fromField) reactTo(event, opts); // 本塁打は homeRunFx の中で
    if (wasUserBatting && ['hit', 'walk', 'hbp', 'ibb', 'error'].includes(event.kind)) later(() => play('onbase'), 420);
    const sub = event.runs ? `${event.runs}点！` : '';
    const big = overlayFor(event);
    const cls = `${resultCls(event)} ` + (event.kind === 'hr' ? 'is-hr' : ['double_play', 'error'].includes(event.kind) ? 'is-big' : event.kind === 'hbp' ? 'is-hbp' : event.kind === 'ibb' ? 'is-ibb' : STEAL_KINDS.includes(event.kind) ? stealCls(event) : '');
    const ms = event.kind === 'hr' ? RESULT_MS + 600 : RESULT_MS;
    const sOk = stealOutcome(event);
    if (sOk !== null && steal) { showStealRunner(sOk ? 'safe' : 'out'); steal.done = true; dom.stealPrompt?.classList.remove('show'); }
    // 投球結果のあとに盗塁の結果（event.steal）を続けて見せる
    const then = sOk !== null && !STEAL_KINDS.includes(event.kind)
      ? () => showOverlay(sOk ? '盗塁成功！' : 'アウト！（盗塁失敗）', stealSub(event), RESULT_MS, () => showSubs(subs, afterResult), sOk ? 'is-steal' : 'is-steal-out', true)
      : () => showSubs(subs, afterResult);
    if (sOk !== null) later(() => play(sOk ? 'cheer' : 'out'), 250);
    if (event.kind === 'hr' && !opts.fromField) { homeRunFx(event, sub, then); return; }
    // サヨナラは結果のスタンプを短くして walkoffFx（afterResult）へ
    showOverlay(big, sub || (STEAL_KINDS.includes(event.kind) ? stealSub(event) : ''), isWalkoff() ? 600 : ms, then, cls, true);
  }

  /** 攻撃側 side から見た点差 */
  function leadOf(s, side) {
    const sc = engine.summary(s)?.score || { away: 0, home: 0 };
    const other = side === 'away' ? 'home' : 'away';
    return (Number(sc[side]) || 0) - (Number(sc[other]) || 0);
  }

  /** 実況用の状況（s の打者・投手・カウント）。extra で上書き */
  function talkCtx(extra = {}, s = state) {
    const side = battingSide(s);
    const batter = engine.getBatter(s);
    let view = null;
    try { view = batter ? engine.lineupView(s, side).find((l) => l.id === batter.id) : null; } catch (e) { /* ignore */ }
    const pos = view?.pos || batter?.pos || '';
    const pitcher = engine.getPitcher(s);
    return {
      name: batter?.name, order: view ? view.slot + 1 : null, pos: POS_NAMES[pos] || pos,
      stats: s.stats?.[batter?.id] || {}, pa: (atBatChips[batter?.id]?.length || 0) + 1,
      balls: s.balls ?? 0, strikes: s.strikes ?? 0, outs: s.outs ?? 0, bases: (s.bases || []).map(Boolean),
      inning: s.inning, half: s.half, innings: s.innings ?? ctx.settings?.innings ?? 9, lead: leadOf(s, side),
      pitcherName: pitcher?.name, pitcherK: s.stats?.[pitcher?.id]?.k ?? 0, userBatting: side === (s.userSide || 'away'),
      ...extra,
    };
  }

  /** 投球後の「球種 球速」テロップ（ゾーンの右下） */
  function showPitchInfo(prev, ev) {
    const type = ev?.pitch?.type;
    if (!type || !dom.pitchInfo) return;
    const evK = Number(ev.pitch.kmh ?? ev.pitch.speed);
    const kmh = evK > 60 && evK < 200 ? Math.round(evK)
      : (flight?.kmh && flight.pitch?.type === type ? flight.kmh : pitchKmh(engine.getPitcher(prev), type, ev));
    dom.piType.textContent = PITCH_TYPES[type]?.name || type;
    dom.piKmh.textContent = `${kmh}km/h`;
    // ユーザーが投げた球: タイミング判定（ベスト / グッド / ふつう / ミス）も出す
    const g = flight?.grade && flight.pitch?.type === type ? flight.grade : null;
    if (dom.piGrade) {
      dom.piGrade.textContent = guess ? (readFactor(guess,type)>1 ? '読みどおり！しっぽブン！' : '読み外れ') : g ? GRADES[g].label : '';
      dom.piGrade.className = `pi-grade${g ? ` g-${g}` : ''}`;
    }
    restartAnim(dom.pitchInfo, 'show');
    cancel(pitchInfoTimer);
    pitchInfoTimer = later(() => { pitchInfoTimer = 0; dom.pitchInfo?.classList.remove('show'); }, PITCH_INFO_MS);
  }

  /** ホームランの飛距離（m）。ball.distance が無ければ打者のパワーから推定 */
  function hrDistance(event) {
    const d = Number(event?.ball?.distance ?? event?.distance);
    if (d > 60 && d < 220) return Math.round(d);
    const pw = Number(engine.getBatter(state)?.power) || 60;
    return Math.round(clamp(102 + (pw - 50) * 0.5 + Math.random() * 22, 98, 160));
  }

  /**
   * ホームラン演出（約 3 秒・タップ/Z でスキップ）: バット投げ → カメラがスタンドへ寄る → 歓声とファンファーレ → 飛距離テロップ
   */
  function homeRunFx(event, sub, then) {
    const root = dom.root;
    const dist = hrDistance(event);
    const ids = [];
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      fxSkip = null;
      ids.forEach(cancel);
      root?.classList.remove('hr-cam');
      dom.batterChibi?.classList.remove('bat-flip');
      clearReactions();
      if (dom.overlay) dom.overlay.className = 'overlay';
      duckMusic(300);
      then();
    };
    fxSkip = finish;
    duckMusic(HR_FX_MS + 600);
    play('crowd');
    // 投手は打球を見上げる・球審は腕を回す・打者はバットを投げて両手を上げる
    clearReactions();
    pitcherReact('rx-sky', '', '', 'face-sad');
    ids.push(later(() => umpSignal('hr'), 250));
    ids.push(later(() => restartAnim(dom.batterChibi, 'bat-flip'), 400));
    ids.push(later(() => {
      dom.batterChibi?.classList.add('rx-arms');
      batterReactPose([pose(0, {}), pose(260, { G: [62, -16], phi: 160, eps: 50, r: 0.6, fe: -1 }), pose(700, { G: [62, -20], phi: 160, eps: 50, r: 0.6, fe: -1 })], false);
    }, 520));
    ids.push(later(() => { root?.classList.add('hr-cam'); play('fanfare'); }, 700));
    ids.push(later(() => {
      dom.overlayBig.textContent = event.ball && event.ball.isHomeRun === false ? 'ランニングホームラン！' : 'ホームラン！';
      dom.overlaySub.textContent = `飛距離 ${dist}m${sub ? `　${sub}` : ''}`;
      dom.overlayBig.style.fontSize = '';
      dom.overlay.className = 'overlay show r-hr is-hr hr-caption';
    }, 1000));
    ids.push(later(() => play('cheer'), 1500));
    ids.push(later(finish, HR_FX_MS));
  }

  /** チャンス（自チームの攻撃で二塁・三塁に走者）: バナーとチャンステーマ。打席が終わって解消したら通常の曲へ */
  function updateChance(newAtBat) {
    const b = state.bases || [];
    const batting = userBatting();
    const chance = batting && !!(b[1] || b[2]) && !engine.isGameOver(state);
    if (chance && !chanceOn) { chanceOn = true; try { ctx.music?.play?.('chance'); } catch (e) { /* ignore */ } }
    else if (!chance && chanceOn && (newAtBat || !batting)) { chanceOn = false; try { ctx.music?.play?.('game'); } catch (e) { /* ignore */ } }
    if (chance && chanceShownFor !== atBatKey) {
      chanceShownFor = atBatKey;
      const key = atBatKey;
      // 結果テロップが消えてから出す
      later(() => { if (atBatKey === key && userBatting()) { restartAnim(dom.chance, 'go'); play('chance'); } }, 250);
    }
  }
  const stealCls = (event) => (stealOutcome(event) ? 'is-steal' : 'is-steal-out');
  const stealSub = (event) => {
    const t = event?.steal?.text || '';
    if (t && t.length <= 26) return t;
    return steal?.to === 1 ? '二塁へ' : steal?.to === 2 ? '三塁へ' : '';
  };

  /** 交代イベントを短いオーバーレイで順に表示 */
  function showSubs(subs, then) {
    if (!subs.length) { then(); return; }
    const [ev, ...rest] = subs;
    if (dom.overlay) dom.overlay.className = 'overlay';
    resetBall();
    const label = SUB_LABEL[ev.subType] || '選手交代';
    const team = state.teams[ev.side];
    tickerText = `${team?.short ? `[${team.short}] ` : ''}${ev.text || label}`;
    render();
    play('select');
    showOverlay(label, ev.text || '', SUB_OVERLAY_MS, () => showSubs(rest, then), 'is-sub', true);
  }

  function afterResult() {
    if (destroyed) return;
    resetBall();
    if (engine.isGameOver(state)) {
      phase = 'over';
      if (isWalkoff()) { walkoffFx(() => ctx.onGameOver?.(state)); return; }
      play('gameset');
      duckMusic(GAMESET_MS + 400);
      tickerText = '試合終了！';
      render();
      showOverlay('GAME SET', `${state.teams.away.name} ${scores().away} - ${scores().home} ${state.teams.home.name}`, GAMESET_MS + 400, null);
      later(() => ctx.onGameOver?.(state), GAMESET_MS);
      return;
    }
    const batting = battingSide();
    if (batting !== lastBatting) {
      lastBatting = batting;
      phase = 'change';
      render();
      // イニング別スコアボード（約 1.6 秒、スキップ可）。ナイターの切り替えもこの帯の裏で
      showInningBoard(() => {
        lastResultAt = 0;
        enterReady();
      });
      return;
    }
    enterReady();
  }

  // ---------- 昼 / ナイター ----------
  /** 設定 timeOfDay: 'day' | 'night' | 'auto'（既定。試合の後半から照明が灯る: 9回制は5回、6回制は4回、3回制は2回から） */
  function isNight() {
    const mode = ctx.settings?.timeOfDay;
    if (mode === 'night') return true;
    if (mode === 'day') return false;
    const n = Number(state?.innings) || Number(ctx.settings?.innings) || 9;
    return (Number(state?.inning) || 1) >= Math.max(2, Math.ceil((n * 5) / 9));
  }

  // ---------- バックスクリーンのビジョン（js/stadium.js の data-sb の文字だけ書き換える） ----------
  function updateBoard(batter) {
    const sb = dom.sb;
    if (!sb || !state) return;
    const set = (k, v, cls) => {
      const n = sb[k];
      if (!n) return;
      const t = String(v);
      if (sbLast[k] !== t) { sbLast[k] = t; n.textContent = t; }
      if (cls !== undefined && sbLast[`c:${k}`] !== cls) { sbLast[`c:${k}`] = cls; n.setAttribute('class', cls); }
    };
    const sc = state.score || {};
    const away = sc.away || [], home = sc.home || [];
    const inn = Number(state.inning) || 1;
    const over = engine.isGameOver(state);
    const first = Math.max(0, Math.max(inn, away.length) - 9); // 延長は直近 9 回
    for (let i = 0; i < 9; i++) {
      const k = first + i;
      const nowA = !over && k === inn - 1 && state.half === 'top';
      const nowH = !over && k === inn - 1 && state.half === 'bottom';
      set(`n${i}`, k + 1);
      set(`a${i}`, away[k] ?? '', nowA ? 'st-ls now' : 'st-ls');
      set(`h${i}`, home[k] ?? (over && away[k] !== undefined ? 'X' : ''), nowH ? 'st-ls now' : 'st-ls');
    }
    const t = scores();
    set('aR', t.away);
    set('hR', t.home);
    set('at', (state.teams.away.short || state.teams.away.name || 'A').slice(0, 1));
    set('ht', (state.teams.home.short || state.teams.home.name || 'H').slice(0, 1));
    const nm = String(batter?.name || '');
    set('name', nm.length > 7 ? `${nm.slice(0, 6)}…` : nm);
    set('inn', inningLabel());
    set('cnt', over ? 'GAME SET' : `B${state.balls ?? 0} S${state.strikes ?? 0} O${state.outs ?? 0}`);
  }

  // ---------- 球審のシグナル ----------
  /** kind: strike | k（見逃し三振のパンチアウト）| foul | hr | fair | hbp | out | safe | play。ボールは動かない（実際の球審と同じ） */
  function umpSignal(kind) {
    const n = dom.ump;
    if (!n || !kind) return;
    clearTimeout(umpTimer);
    [...n.classList].filter((c) => c.startsWith('sig-')).forEach((c) => n.classList.remove(c));
    void n.offsetWidth; // 同じシグナルの連続でも頭から
    n.classList.add(`sig-${kind}`);
    n.dataset.sig = kind; // 検証用（最後に出したシグナル）
    umpTimer = setTimeout(() => { umpTimer = 0; n.classList.remove(`sig-${kind}`); }, UMP_MS[kind] || 800);
  }
  /** 球審の声（voice: sound.js の名前）とシグナルを同じ瞬間に */
  function umpCall(voice, sig, delay = 0) {
    const go = () => { if (voice) play(voice); if (sig) umpSignal(sig); };
    if (delay > 0) later(go, delay); else go();
  }
  /** 本塁での際どいプレー（送球が本塁へ、走者の到達と送球の差が小さい）→ 'out' | 'safe' | null */
  function homePlay(event) {
    if (Number(event?.throwTo) !== 4 || !Array.isArray(event.runnerResults)) return null;
    const ta = Number(event.throwArrive);
    const close = (r) => !Number.isFinite(ta) || !Number.isFinite(Number(r.arrive)) || Math.abs(Number(r.arrive) - ta) < 0.6;
    const outR = event.runnerResults.find((r) => r.out && r.from >= 1);
    if (outR && close(outR)) return 'out';
    const safeR = event.runnerResults.find((r) => r.to === 4 && r.from >= 1);
    if (safeR && close(safeR)) return 'safe';
    return null;
  }

  // ---------- 打席結果のあとのリアクション（打者・投手）。結果スタンプと並行、RESULT_MS 内 ----------
  const BX_CLASSES = ['rx-kswing', 'rx-look', 'rx-pump', 'rx-arms', 'rx-hbp'];
  const PX_CLASSES = ['rx-fist', 'rx-sky', 'rx-slump', 'rx-bow', 'rx-cap', 'face-happy', 'face-sad'];
  function clearReactions() {
    reactIds.forEach(cancel);
    reactIds = [];
    dom.batterChibi?.classList.remove(...BX_CLASSES);
    dom.pitcherChibi?.classList.remove(...PX_CLASSES);
    dom.batterWrap?.classList.remove('jog-out');
    [dom.bMark, dom.pMark].forEach((m) => { if (m) { m.className = 'rx-mark'; m.textContent = ''; } });
  }
  const reactLater = (fn, ms) => { reactIds.push(later(fn, ms)); };
  /** 吹き出しの記号（「？」「！」など。独自の短い文字） */
  function rxMark(node, text, kind) {
    if (!node || !text) return;
    node.textContent = text;
    node.className = `rx-mark mk-${kind}`;
    restartAnim(node, 'show');
  }
  /** 打者のパーツへリアクションの姿勢を再生（スイング中でも上書き。withBat=false ならバットは動かさない＝落とした・投げた後） */
  function batterReactPose(keys, withBat = true) {
    const n = dom.batterChibi;
    if (!n || typeof n.animate !== 'function' || reduceMotion()) return;
    swingAnims.forEach((a) => { try { a.cancel(); } catch (e) { /* ignore */ } });
    swingAnims = [];
    n.classList.remove('swing-meet', 'swing-power');
    cancelLoad();
    const sw = buildSwing(keys);
    n.querySelectorAll('[data-bt]').forEach((part) => {
      const k = part.dataset.bt;
      if (!withBat && (k === 'batw' || k === 'bat' || k === 'trail')) return;
      const frames = sw.frames[k];
      if (frames) loadAnims.push(part.animate(frames, { duration: sw.dur, easing: 'ease-out', fill: 'forwards' }));
    });
  }
  function pitcherReact(cls, mark, markKind, face) {
    const p = dom.pitcherChibi;
    if (!p) return;
    p.classList.remove('windup', 'follow', ...PX_CLASSES);
    void p.offsetWidth;
    cls.split(' ').filter(Boolean).forEach((c) => p.classList.add(c));
    if (face) p.classList.add(face);
    if (mark) rxMark(dom.pMark, mark, markKind || 'info');
  }
  /** 安打: バットを置いて走り出し、走りながら拳を突き上げる（alreadyRunning = 試合画面の打球でもう走り出している） */
  function batterPumpRun(alreadyRunning) {
    const n = dom.batterChibi, w = dom.batterWrap;
    if (!n || !w) return;
    n.classList.add('rx-pump');
    rxMark(dom.bMark, '！', 'good');
    if (reduceMotion()) return;
    if (!alreadyRunning) { restartAnim(n, 'drop-bat'); restartAnim(w, 'run-out'); }
    const up = (t, y) => pose(t, { G: [72, y], phi: 160, eps: 50, r: 0.7, fe: -1 });
    batterReactPose([pose(0, {}), up(140, 36), up(280, -2), up(420, 30), up(560, -4)], false);
  }
  /**
   * 結果ごとのリアクション表（docs/research/PAWAPURO-PRESENTATION.md P1-2）
   * 空振り三振: 打者はよろけてうなだれる・投手は拳 / 見逃し三振: 打者は球審を振り返る・投手は拳
   * 安打: 打者は走りながら拳を突き上げる・投手は帽子に手をやってうつむく / 本塁打: homeRunFx（バット投げ → 両手を上げる、投手は打球を見上げる）
   * 四球: 打者はバットを置いて一塁へ・投手は天を仰ぐ / 死球: 打者は痛がって一塁へ・投手は帽子を取って頭を下げる
   */
  function reactTo(event, opts = {}) {
    clearReactions();
    const k = event.kind;
    const n = dom.batterChibi;
    if (k === 'strikeout') {
      pitcherReact('rx-fist', '！', 'good', 'face-happy');
      if (event.swing) {
        // スイングを振り切ってから（スイング 350〜420ms）よろけてうなだれる
        reactLater(() => {
          n?.classList.add('rx-kswing');
          rxMark(dom.bMark, 'がくっ', 'sad');
          batterReactPose([pose(0, {}), pose(150, { G: [86, 104], phi: 290, eps: -50, r: 0.55, tilt: 9, ff: [-7, -2], bk: 8, heel: 6 }),
            pose(480, { G: [88, 112], phi: 296, eps: -62, r: 0.5, tilt: 11, ff: [-7, -2], bk: 8, heel: 4 })]);
        }, 300);
      } else {
        reactLater(() => {
          n?.classList.add('rx-look');
          rxMark(dom.bMark, '？', 'info');
          batterReactPose([pose(0, {}), pose(180, { G: [112, 60], phi: 150, eps: 34, r: -0.22, tilt: -3 }), pose(600, { G: [112, 62], phi: 150, eps: 30, r: -0.22, tilt: -3 })]);
        }, REACT_DELAY_MS);
      }
      return;
    }
    if (k === 'hit' || (k === 'hr' && opts.fromField)) {
      pitcherReact(k === 'hr' ? 'rx-slump' : 'rx-cap', k === 'hr' ? '…' : '', 'sad', 'face-sad');
      // 自動守備（試合画面で打球を見せた）ならもう走り出している → 拳だけ
      const running = !!dom.batterWrap?.classList.contains('run-out');
      reactLater(() => batterPumpRun(running), REACT_DELAY_MS);
      return;
    }
    if (k === 'walk' || k === 'ibb') {
      pitcherReact('rx-sky', '', '', 'face-sad');
      reactLater(() => {
        rxMark(dom.bMark, '♪', 'good');
        if (reduceMotion()) return;
        restartAnim(n, 'drop-bat');
        restartAnim(dom.batterWrap, 'jog-out');
      }, REACT_DELAY_MS + 80);
      return;
    }
    if (k === 'hbp') {
      pitcherReact('rx-bow', '', '', '');
      reactLater(() => {
        n?.classList.add('rx-hbp');
        rxMark(dom.bMark, 'いてて', 'sad');
        if (reduceMotion()) return;
        restartAnim(n, 'drop-bat');
        restartAnim(dom.batterWrap, 'jog-out');
      }, REACT_DELAY_MS + 120);
      return;
    }
    if (OUT_KINDS.includes(k) && k !== 'caught_stealing') pitcherReact('', '', '', 'face-happy');
  }

  // ---------- 攻守交代: イニング別スコアボード ----------
  function boardHTML() {
    const sc = state.score || {};
    const away = sc.away || [], home = sc.home || [];
    const n = Math.max(Number(state.innings) || 9, away.length, home.length);
    // 終わった半イニング（今が裏なら同じ回の表、今が表なら前の回の裏）
    const endInn = state.half === 'bottom' ? state.inning : state.inning - 1;
    const endHalf = state.half === 'bottom' ? 'top' : 'bottom';
    const cols = Array.from({ length: n }, (_, i) => i);
    const t = scores();
    const row = (side, arr) => {
      const team = state.teams[side];
      const cells = cols.map((i) => {
        const v = arr[i];
        const just = i === endInn - 1 && side === (endHalf === 'top' ? 'away' : 'home');
        return `<span class="${just ? 'just' : ''}${just && Number(v) > 0 ? ' scored' : ''}">${v ?? ''}</span>`;
      }).join('');
      return `<div class="ib-row"><span class="ib-team"><i style="background:${esc(team.color)}">${esc(team.short || '')}</i><em>${esc(team.name)}</em></span>${cells}`
        + `<b>${t[side] ?? 0}</b><b>${state.hits?.[side] ?? 0}</b><b>${state.errors?.[side] ?? 0}</b></div>`;
    };
    const side = battingSide();
    const next = state.teams[side];
    const nb = engine.getBatter(state);
    let order = '';
    try { const v = nb ? engine.lineupView(state, side).find((l) => l.id === nb.id) : null; if (v) order = `${v.slot + 1}番 ${nb.name}から`; } catch (e) { /* ignore */ }
    return `<div class="ib-card" style="--cols:${n}">`
      + `<div class="ib-title"><b>${endInn}回${endHalf === 'top' ? '表' : '裏'}</b> 終了</div>`
      + `<div class="ib-grid"><div class="ib-row head"><span class="ib-team"></span>${cols.map((i) => `<span>${i + 1}</span>`).join('')}<b>R</b><b>H</b><b>E</b></div>`
      + `${row('away', away)}${row('home', home)}</div>`
      + `<div class="ib-next">${esc(inningLabel())} <b>${esc(next?.name ?? '')}</b>の攻撃${order ? `<small>${esc(order)}</small>` : ''}</div></div>`;
  }
  /** 攻守交代のスコアボード帯（約 1.6 秒、Z/Enter/タップでスキップ） */
  function showInningBoard(then) {
    const b = dom.board;
    if (!b) { showOverlay(`${inningLabel()} の攻撃`, '', CHANGE_MS, then); return; }
    if (dom.overlay) dom.overlay.className = 'overlay';
    clearReactions();
    resetBatterMotion(); // 次の攻撃側の打者に変わっているので、前の打者のリアクションを消す
    b.innerHTML = boardHTML();
    restartAnim(b, 'show');
    play('select');
    let done = false;
    let id = 0;
    const finish = () => {
      if (done) return;
      done = true;
      cancel(id);
      if (fxSkip === finish) fxSkip = null;
      b.classList.remove('show');
      then();
    };
    id = later(finish, INNING_BOARD_MS);
    later(() => { if (!done && !fxSkip) fxSkip = finish; }, 120);
  }

  // ---------- サヨナラ ----------
  /** 最後のプレーが裏の攻撃で、後攻が勝って試合が終わった */
  function isWalkoff() {
    const t = scores();
    return engine.isGameOver(state) && lastEventSide === 'home' && Number(t.home) > Number(t.away);
  }
  /**
   * サヨナラの演出（約 3.6 秒、Z/Enter/タップでスキップ）: 「サヨナラ！」の帯 → 勝ったチームの選手がベンチから本塁へ駆け寄って跳ねる
   * → 独自の短いジングル → 小さく GAME SET → then（結果画面へ）
   */
  function walkoffFx(then) {
    const wrap = dom.walkoff;
    const t = scores();
    const winSide = Number(t.home) > Number(t.away) ? 'home' : 'away';
    const team = state.teams[winSide] || {};
    const userWon = winSide === userSide();
    if (!wrap) { then(); return; }
    let nums = [];
    try { nums = engine.lineupView(state, winSide).map((l) => l.player?.number ?? '').slice(0, 8); } catch (e) { /* ignore */ }
    while (nums.length < 8) nums.push('');
    // 本塁（x≈640, y≈600）のまわりに集まる。左右（両ベンチの方向）から交互に駆け寄る
    const spots = [[560, 470, -1], [720, 476, 1], [470, 500, -1], [810, 504, 1], [640, 440, -1], [380, 530, -1], [900, 536, 1], [640, 516, 1]];
    const mates = spots.map(([x, y, from], i) => `<div class="wo-mate" style="left:${x}px;top:${y}px;--from:${from * (760 + i * 40)}px;--d:${(0.07 * i).toFixed(2)}s;--hop:${(0.42 + (i % 3) * 0.05).toFixed(2)}s">`
      + chibiHTML('wo-chibi', team.color || '#E5484D', nums[i]) + '</div>').join('');
    const COLORS = ['#FFD54A', '#FF4FA3', '#7FD1FF', '#9BF0A4', '#fff', team.color || '#E5484D'];
    const conf = Array.from({ length: 24 }, (_, i) => `<i style="left:${4 + ((i * 37) % 92)}%;background:${esc(COLORS[i % COLORS.length])};--d:${((i % 8) * 0.12).toFixed(2)}s;--r:${(i * 47) % 360}deg"></i>`).join('');
    const sa = esc(state.teams.away.short || state.teams.away.name), sh = esc(state.teams.home.short || state.teams.home.name);
    wrap.innerHTML = `<div class="wo-shade"></div><div class="wo-mates">${mates}</div><div class="wo-conf">${conf}</div>`
      + `<div class="wo-banner"><b>サヨナラ！</b><span>${userWon ? 'サヨナラ勝ち！' : `${esc(team.name || '')}のサヨナラ勝ち`}</span></div>`
      + `<div class="wo-gameset">GAME SET　${sa} ${t.away} - ${t.home} ${sh}</div>`;
    if (dom.overlay) dom.overlay.className = 'overlay';
    resetBall();
    clearReactions();
    try { ctx.music?.stop?.(300); } catch (e) { /* ignore */ }
    tickerText = userWon ? 'サヨナラ勝ち！ 劇的な幕切れ！' : `${team.name || ''}、サヨナラ勝ち…`;
    render();
    restartAnim(wrap, 'show');
    play('crowd');
    const ids = [];
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      ids.forEach(cancel);
      if (fxSkip === finish) fxSkip = null;
      then();
    };
    ids.push(later(() => wrap.classList.add('rush'), 300));
    ids.push(later(() => play('walkoff'), 700));
    ids.push(later(() => play('cheer'), 1400));
    ids.push(later(() => wrap.classList.add('end'), 2600));
    ids.push(later(finish, WALKOFF_MS));
    ids.push(later(() => { if (!done) fxSkip = finish; }, 250));
  }

  // ---------- 采配（選手交代） ----------
  function canOpenSubs() {
    return !!state && phase === 'ready' && pitchStep !== 'windup' && !subsMenu && !fieldView && !ffView && !state.pending && !flight
      && !engine.isGameOver(state) && typeof openSubsMenu === 'function';
  }

  function showChart() {
    chartQueued = false;
    cancel(autoPitchTimer);
    autoPitchTimer = 0;
    held.clear();
    phase = 'menu';
    const resume = value => {
      subsMenu = null;
      if (destroyed) return;
      guess = userBatting() ? value : null;
      phase = 'ready';
      render();
      scheduleAutoPitch();
    };
    try {
      const close = openChart(el, state, resume, guess);
      subsMenu = { close, handleKey(key){ if (key === 'esc') close(); } };
    } catch (err) { console.error(err); resume(guess); }
  }

  function openSubs() {
    if (!canOpenSubs()) return;
    cancel(autoPitchTimer);
    autoPitchTimer = 0;
    phase = 'menu';
    play('select');
    try {
      subsMenu = openSubsMenu(el, {
        state, side: userSide(), engine,
        mode: userBatting() ? 'batting' : 'fielding',
        onApply(newState, text) {
          if (!newState) return;
          state = newState;
          logSeen = (state.log || []).length; // 自分の交代はオーバーレイ不要
          tickerText = text || '選手交代';
          render();
        },
        onClose() {
          subsMenu = null;
          if (destroyed) return;
          phase = 'ready';
          enterReady();
        },
      });
    } catch (e) {
      console.error(e);
      subsMenu = null;
      phase = 'ready';
      enterReady();
      return;
    }
    render();
  }

  /** 球種パネル: 矢印で球種を選ぶ（同じ方向を押し直すと次の候補 → 最後はストレートへ戻る） */
  function selectByArrow(key) {
    const list = userPitches();
    const fbIdx = Math.max(0, list.findIndex((p) => p.type === 'fastball'));
    if (key === 'up') { // ↑ = ストレート（中央）へ戻す
      const centre = list.map((p, i) => ({ p, i })).filter(({ p }) => p.dir === '●');
      const at = centre.findIndex((c) => c.i === pitchIdx);
      pitchIdx = centre.length ? centre[(at + 1) % centre.length].i : fbIdx;
      return true;
    }
    const cand = list.map((p, i) => ({ p, i })).filter(({ p }) => p.dir !== '●' && DIR_VEC[p.dir]);
    let vx = 0, vy = 0;
    held.forEach((k) => { const v = ARROW_VEC[k]; if (v) { vx += v[0]; vy += v[1]; } });
    const cycle = (arr) => {
      const at = arr.findIndex((c) => c.i === pitchIdx);
      pitchIdx = at < 0 ? arr[0].i : at + 1 < arr.length ? arr[at + 1].i : fbIdx;
    };
    if (vx && vy) {
      const exact = cand.filter(({ p }) => DIR_VEC[p.dir][0] === Math.sign(vx) && DIR_VEC[p.dir][1] === Math.sign(vy));
      if (exact.length) { cycle(exact); return true; }
    }
    const [kx, ky] = ARROW_VEC[key];
    const scored = cand.map((c) => {
      const [dx, dy] = DIR_VEC[c.p.dir];
      return { ...c, dot: (dx * kx + dy * ky) / Math.hypot(dx, dy) };
    }).filter((c) => c.dot > 0.1).sort((a, b) => b.dot - a.dot || a.i - b.i);
    if (!scored.length) return false;
    cycle(scored);
    return true;
  }

  function setPitchStep(step) {
    pitchStep = step;
    dialKey = '';
    held.clear();
    play('select');
    tickerText = readyHint();
    render();
  }

  /**
   * 投球（プロ野球ゲームのリリース判定を参考にしたオリジナル）: 1 回目の Z/投げる で投球モーション開始 →
   * 狙いの周りに縮むリング（WINDUP_MS で 0 まで）が出る。制球リング（目標）に重なった瞬間に 2 回目を押すほど良い判定。
   * 押さなければ「ふつう」で投げる。投手のちびキャラのモーションはリングと同じ長さで再生する。
   */
  function startWindup() {
    pitchStep = 'windup';
    windup = { start: now(), pressedAt: 0, grade: null };
    held.clear();
    play('select');
    const n = dom.pitcherChibi;
    if (n) {
      n.classList.remove('follow');
      n.style.setProperty('--wu', `${WINDUP_MS + RELEASE_MS}ms`);
      restartAnim(n, 'windup');
    }
    batterLoad(WINDUP_MS);
    if (dom.root) dom.root.dataset.windup = '1';
    tickerText = touchUI() ? 'リングが重なった瞬間に「いま！」（画面タップでもOK）' : 'リングが重なった瞬間に Z！';
    render();
  }
  /** 2 回目の押下（at = 押した時刻。タッチは指が触れた時刻） */
  function secondPress(at) {
    if (!windup || windup.pressedAt) return;
    const t = Number.isFinite(at) ? clamp(at, windup.start, now()) : now();
    const k = clamp((t - windup.start) / WINDUP_MS, 0, 1);
    windup.pressedAt = now();
    windup.grade = gradeAt(k);
    showGradePop(windup.grade);
  }
  function showGradePop(grade) {
    const n = dom.gradePop;
    if (!n) return;
    n.textContent = GRADES[grade]?.label || '';
    n.className = `grade-pop g-${grade}`;
    n.style.left = `${(ZONE_CX + aim.x * CELL).toFixed(1)}px`;
    n.style.top = `${(ZONE_CY + aim.y * CELL - 40).toFixed(1)}px`;
    restartAnim(n, 'go');
    play(grade === 'miss' ? 'ball' : 'select');
  }
  function releasePitch() {
    const grade = windup?.grade || 'normal';
    windup = null;
    if (dom.root) delete dom.root.dataset.windup;
    const n = dom.pitcherChibi;
    if (n) { n.classList.remove('windup'); restartAnim(n, 'follow'); later(() => n.classList.remove('follow'), 320); }
    userThrow(grade);
  }

  // ---------- input ----------
  function handleKey(key) {
    if (destroyed || !state) return;
    if (ffView) { ffView.handleKey(key === 'swing' ? 'z' : key); return; } // 早送り: Z/Enter = はやく、Esc/X = ふつうに見る
    if (fxSkip && ['z', 'x', 'enter', 'swing'].includes(key)) { fxSkip(); return; } // 演出のスキップ
    if (key === 'swing' && (subsMenu || fieldView || !userBatting())) key = 'z'; // タッチの大ボタン: 打席以外は Z と同じ
    if (subsMenu) { subsMenu.handleKey(key); return; }
    if (fieldView) { fieldView.handleKey(key, true); return; }
    if (phase === 'over' || phase === 'idle') return;
    if (key === 'chart') {
      if (canOpenSubs()) showChart();
      else { chartQueued = !chartQueued; render(); }
      return;
    }
    if (key === 'esc') { if (canOpenSubs()) openSubs(); return; }
    const isArrow = !!ARROW_VEC[key];
    const fresh = isArrow && !held.has(key); // キーリピートは移動の継続としてのみ扱う
    if (isArrow) {
      if (!heldArrows()) holdStart = now(); // 押し始め → ゆっくりから加速
      held.add(key);
    }
    if (key === 'center') { recenterCursor(); return; }
    const batting = userBatting();
    if (batting) {
      if (isArrow) {
        if (fresh && (phase === 'ready' || phase === 'pitching') && !flight?.swung) {
          const [vx, vy] = ARROW_VEC[key];
          cursor.x = clamp(cursor.x + vx * TAP_NUDGE, -CURSOR_LIMIT, CURSOR_LIMIT);
          cursor.y = clamp(cursor.y + vy * TAP_NUDGE, -CURSOR_LIMIT, CURSOR_LIMIT);
          renderControls();
        }
        return;
      }
      if (key === 'z') {
        if (phase === 'pitching') userSwing(buntStance ? 'bunt' : 'meet');
        return;
      }
      if (key === 'swing') { // タッチ: 選んだ打ち方で振る
        const m = currentSwingMode();
        if (phase === 'pitching') userSwing(m);
        else if (m === 'power') { powerFlashUntil = now() + POWER_FLASH_MS; renderControls(); }
        return;
      }
      if (key === 'x') {
        powerFlashUntil = now() + POWER_FLASH_MS;
        if (phase === 'pitching') userSwing('power');
        else renderControls();
        return;
      }
      if (key === 'bunt') {
        if (phase === 'ready') setBuntStance(!buntStance);
        else if (phase === 'pitching' && !flight?.swung && !flight?.take) {
          if (!buntStance) setBuntStance(true);
          else userSwing('bunt');
        }
        return;
      }
      if (key === 'steal') { toggleSteal(); return; }
      if (key === 'enter' && phase === 'ready') startCpuPitch(true);
      return;
    }
    // 自分で投げない試合形式: Z / Enter で次の投球まで早送り（矢印・X は使わない）
    if (!manualPitching()) {
      if ((key === 'z' || key === 'enter') && phase === 'ready') cpuThrow();
      return;
    }
    // ユーザー投球: 球種ボタン → コース → 投げる（タイミングリング）
    if (phase !== 'ready') return;
    if (pitchStep === 'select') {
      if (isArrow) {
        if (fresh && selectByArrow(key)) { play('select'); render(); }
        return;
      }
      if (key === 'z' || key === 'enter') setPitchStep('aim');
      return;
    }
    if (pitchStep === 'windup') {
      if (key === 'z' || key === 'enter' || key === 'x') secondPress();
      return;
    }
    if (isArrow) {
      if (fresh) {
        const [vx, vy] = ARROW_VEC[key];
        aim.x = clamp(aim.x + vx * TAP_NUDGE, -AIM_LIMIT, AIM_LIMIT);
        aim.y = clamp(aim.y + vy * TAP_NUDGE, -AIM_LIMIT, AIM_LIMIT);
        renderControls();
      }
      return;
    }
    if (key === 'z' || key === 'enter') { startWindup(); return; }
    if (key === 'x') setPitchStep('select');
  }

  /** キーを離した（カーソル移動の停止・守備ビューの移動キー用） */
  function handleKeyUp(key) {
    if (destroyed) return;
    if (key === 'swing') key = 'z';
    held.delete(key);
    if (!heldArrows()) holdStart = 0; // 離したら即停止（次は再びゆっくりから）
    if (fieldView && !subsMenu) fieldView.handleKey(key, false);
  }

  /**
   * タッチのドラッグでカーソルを動かす（トラックパッド風の相対移動）。dx/dy はステージ座標の px。
   * 打席中はミートカーソル、投球のコース選択中は狙いを動かす。動かしたら true。
   */
  function dragCursor(dx, dy) {
    if (destroyed || !state || subsMenu || fieldView) return false;
    const k = DRAG_GAIN / CELL;
    if (!Number.isFinite(dx) || !Number.isFinite(dy)) return false;
    if (userBatting()) {
      if ((phase === 'ready' || phase === 'pitching') && !flight?.swung) {
        cursor.x = clamp(cursor.x + dx * k, -CURSOR_LIMIT, CURSOR_LIMIT);
        cursor.y = clamp(cursor.y + dy * k, -CURSOR_LIMIT, CURSOR_LIMIT);
        renderControls();
        return true;
      }
      return false;
    }
    if (phase === 'ready' && pitchStep === 'aim') {
      aim.x = clamp(aim.x + dx * k, -AIM_LIMIT, AIM_LIMIT);
      aim.y = clamp(aim.y + dy * k, -AIM_LIMIT, AIM_LIMIT);
      renderControls();
      return true;
    }
    return false;
  }

  // ---------- タッチ（touch.js から） ----------
  /** 今の打ち方（バントの構え優先） */
  function currentSwingMode() { return buntStance ? 'bunt' : swingPref === 'bunt' ? 'meet' : swingPref; }

  /** タッチの画面状態: step = 'bat' | 'select' | 'aim' | 'windup' | ''（それ以外） */
  function touchInfo() {
    if (destroyed || !state || subsMenu || fieldView) return { step: '', swingMode: 'meet', canBunt: false };
    const batting = userBatting();
    let step = '';
    if (batting) step = phase === 'ready' || phase === 'pitching' ? 'bat' : '';
    else if (!manualPitching()) step = 'auto';
    else if (phase === 'ready') step = pitchStep;
    const canBunt = batting && (phase === 'ready' || (phase === 'pitching' && !!flight && !flight.swung && !flight.take));
    return { step, swingMode: currentSwingMode(), canBunt };
  }

  /** タッチの打ち方スイッチ（ミート / 強振 / バント） */
  function setSwingMode(mode) {
    if (destroyed || !state || subsMenu || fieldView || !SWING_MODES.includes(mode) || !userBatting()) return false;
    if (phase !== 'ready' && phase !== 'pitching') return false;
    if (flight?.swung) return false;
    if (mode === 'bunt') {
      if (phase === 'pitching' && flight?.take) return false;
      swingPref = 'bunt';
      prefBatterId = engine.getBatter(state)?.id ?? null;
      if (!buntStance) setBuntStance(true);
    } else {
      swingPref = mode;
      if (buntStance) setBuntStance(false);
      if (mode === 'power') powerFlashUntil = now() + POWER_FLASH_MS;
      play('select');
    }
    render();
    return true;
  }

  /** ステージ座標 → セル単位（ゾーン中心 0） */
  const stageToCell = (sx, sy) => ({ x: (sx - ZONE_CX) / CELL, y: (sy - ZONE_CY) / CELL });
  const canMoveCursor = () => (phase === 'ready' || phase === 'pitching') && !flight?.swung;

  /** ゾーン付近に指が触れた（ステージ座標）。タップとして扱う場所なら true。投球中は見送り判定を少し待つ */
  function touchZoneDown(sx, sy) {
    if (fxSkip && !destroyed) { fxSkip(); return false; } // ホームラン演出をタップでスキップ
    if (destroyed || !state || subsMenu || fieldView || !Number.isFinite(sx) || !Number.isFinite(sy)) return false;
    const p = stageToCell(sx, sy);
    if (userBatting()) {
      const lim = 1.5 + (assistLevel() >= 2 ? ZONE_TAP_PAD_ASSIST : ZONE_TAP_PAD);
      if (!canMoveCursor() || Math.abs(p.x) > lim || Math.abs(p.y) > lim) return false;
      if (phase === 'pitching' && flight && !flight.take) flight.hold = now();
      return true;
    }
    if (autoFielding()) return phase === 'ready'; // タップで早送り
    if (phase === 'ready' && pitchStep === 'windup') { secondPress(now()); return false; } // 画面のどこをタップしても 2 回目
    if (phase === 'ready' && pitchStep === 'aim') {
      const lim = AIM_LIMIT + 0.3;
      return Math.abs(p.x) <= lim && Math.abs(p.y) <= lim;
    }
    return false;
  }

  /** 見送り判定の保留を解く（保留中に判定の時刻を過ぎていたら見送り） */
  function releaseHold() {
    const f = flight;
    if (!f || !f.hold) return;
    f.hold = 0;
    if (f.takeDue && !f.swung && phase === 'pitching') finishPitch(f.pitch, null);
  }
  function touchZoneCancel() { releaseHold(); }

  /**
   * ゾーンをタップした（動かさずに離した）。sx/sy はステージ座標、at は指が触れた時刻（performance.now 基準）。
   * 打席: カーソルをその位置へ。リリース後なら選んだ打ち方でスイング（タイミングは at）。投球: 狙いをその位置へ。
   * 戻り値 'swing' | 'move' | 'aim' | null
   */
  function touchZoneTap(sx, sy, at) {
    if (destroyed || !state || subsMenu || fieldView || !Number.isFinite(sx) || !Number.isFinite(sy)) { releaseHold(); return null; }
    const p = stageToCell(sx, sy);
    if (userBatting()) {
      if (!canMoveCursor()) { releaseHold(); return null; }
      // 打撃アシスト 2 以上: 投球中のタップは「今のカーソル位置」で振る（タップ位置へは動かさない。動かすのはドラッグ）
      const tapSwingsAtCursor = assistLevel() >= 2 && phase === 'pitching';
      if (!tapSwingsAtCursor) {
        cursor.x = clamp(p.x, -CURSOR_LIMIT, CURSOR_LIMIT);
        cursor.y = clamp(p.y, -CURSOR_LIMIT, CURSOR_LIMIT);
        renderControls();
      }
      const t = Number.isFinite(at) ? at : now();
      if (phase === 'pitching' && flight && !flight.swung && !flight.take && t >= flight.start) {
        const f = flight;
        f.hold = 0;
        userSwing(currentSwingMode(), t);
        if (f.swung) return 'swing';
        if (f.takeDue && phase === 'pitching' && flight === f) finishPitch(f.pitch, null);
        return 'move';
      }
      releaseHold();
      return 'move';
    }
    if (autoFielding()) {
      if (phase !== 'ready') return null;
      cpuThrow();
      return 'skip';
    }
    if (phase === 'ready' && pitchStep === 'aim') {
      aim.x = clamp(p.x, -AIM_LIMIT, AIM_LIMIT);
      aim.y = clamp(p.y, -AIM_LIMIT, AIM_LIMIT);
      renderControls();
      return 'aim';
    }
    return null;
  }

  /**
   * 球種パネルのタップ。i = 球種の番号（球種名を押した）、dir = マスの方向（マスの余白を押した）。
   * 選んでいる球種をもう一度押すと決定（コース選びへ）。戻り値 'select' | 'confirm' | null
   */
  function tapPitch(i, dir) {
    if (destroyed || !state || subsMenu || fieldView || userBatting() || phase !== 'ready' || pitchStep !== 'select') return null;
    const list = userPitches();
    let idx = Number.isInteger(i) && i >= 0 && i < list.length ? i : -1;
    if (idx < 0 && dir) {
      const inSlot = list.map((p, k) => ({ p, k })).filter(({ p }) => p.dir === dir);
      if (!inSlot.length) return null;
      const at = inSlot.findIndex((c) => c.k === pitchIdx);
      idx = at < 0 ? inSlot[0].k : inSlot[(at + 1) % inSlot.length].k; // 同じマスに複数なら順番に（1つなら決定）
    }
    if (idx < 0) return null;
    // 1 回のタップで球種を決めてコース選びへ（キーボードは矢印 → Z）
    pitchIdx = idx;
    setPitchStep('aim');
    return 'confirm';
  }

  /** Esc を試合画面で使うか（采配メニュー表示中・開ける状態・守備中） */
  function isCapturingEsc() {
    if (destroyed || !state) return false;
    return !!subsMenu || !!fieldView || !!ffView || canOpenSubs();
  }

  // ---------- lifecycle ----------
  function start() {
    const teams = ctx.teams || [];
    userTeam = teams.find((t) => t.id === ctx.userTeamId) || teams[0];
    cpuTeam = teams.find((t) => t !== userTeam && t.id === ctx.opponentTeamId) || teams.find((t) => t !== userTeam);
    if (!userTeam || !cpuTeam) throw new Error('game.js: チームデータが2チーム分ありません');
    const st = ctx.settings || {};
    const innings = [3, 6, 9].includes(Number(st.innings)) ? Number(st.innings) : 9;
    diff = DIFFICULTY[st.difficulty] || DIFFICULTY.normal;
    const userHome = ctx.userHome === true; // ペナントのホームゲーム（js/season.js）は後攻
    state = userHome
      ? engine.createGame(userTeam, cpuTeam, { innings, userSide: 'home', rng: Math.random })
      : engine.createGame(cpuTeam, userTeam, { innings, userSide: 'away', rng: Math.random }); // rng: 調子を試合ごとに変える
    if (!state) throw new Error('game.js: engine.createGame が GameState を返しませんでした');
    if (!state.userSide) state = { ...state, userSide: userHome ? 'home' : 'away' };
    // 自分で投げない試合形式: ユーザー側の継投（スタミナ切れ・終盤の抑え）もエンジンの CPU 采配に任せる
    state = { ...state, autoUserPitcher: true }; // 継投（スタミナ切れ・終盤の抑え）はエンジンの CPU 采配に任せる（さいはいで手動交代も可）
    if (ctx.scenario) state = startScene(state,ctx.scenario);
    logSeen = (state.log || []).length;
    phase = 'idle';
    cursor = { x: 0, y: 0 };
    aim = { x: 0, y: 0 };
    pitchIdx = 0;
    pitchStep = 'select';
    buntStance = false;
    swingPref = 'meet';
    prefBatterId = null;
    steal = null;
    held.clear();
    holdStart = 0;
    talk.reset();
    atBatKey = '';
    pitchOfAtBat = 0;
    chanceOn = false;
    chanceShownFor = '';
    fxSkip = null;
    lastEventSide = null;
    el.innerHTML = template();
    cacheDom();
    bindInputs();
    lastBatting = battingSide();
    if (!loopRaf) { loopLast = 0; loopRaf = requestAnimationFrame(loop); }
    tickerText = 'プレイボール！';
    render();
    phase = 'change';
    showOverlay(`${inningLabel()} ${state.teams[lastBatting]?.name ?? ''}の攻撃`, ctx.scenario?.title || 'プレイボール！', CHANGE_MS, () => {
      lastResultAt = 0;
      enterReady();
    }, '', true);
    later(() => umpSignal('play'), 350); // 球審が投手を指して「プレイ」
  }

  function destroy() {
    destroyed = true;
    if (ffView) { const v = ffView; ffView = null; try { v.destroy(); } catch (e) { /* ignore */ } }
    if (rafId) cancelAnimationFrame(rafId);
    rafId = 0;
    if (loopRaf) cancelAnimationFrame(loopRaf);
    loopRaf = 0;
    held.clear();
    if (hitRaf) cancelAnimationFrame(hitRaf);
    hitRaf = 0;
    clearTimers();
    clearTimeout(swingTimer);
    clearTimeout(umpTimer);
    swingAnims.forEach((a) => { try { a.cancel(); } catch (e) { /* ignore */ } });
    swingAnims = [];
    if (duckTimer) { clearTimeout(duckTimer); duckTimer = 0; try { ctx.music?.duck?.(false); } catch (e) { /* ignore */ } }
    if (fieldView) { try { fieldView.destroy(); } catch (e) { /* ignore */ } fieldView = null; }
    if (subsMenu) { const m = subsMenu; subsMenu = null; try { m.close(); } catch (e) { /* ignore */ } }
    listeners.forEach(([n, t, f, o]) => n.removeEventListener(t, f, o));
    listeners.length = 0;
    flight = null;
    fxSkip = null;
  }

  return { start, handleKey, handleKeyUp, isCapturingEsc, dragCursor, destroy, touchInfo, setSwingMode, touchZoneDown, touchZoneTap, touchZoneCancel, tapPitch };
}
