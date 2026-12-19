/**
 * 両軍共通のスカウティング。投手ごとの直近8球を、確定済みのログだけから読む。
 * 盗塁・交代・申告敬遠は球数に含めず、継投後は新投手のデータだけを使う。
 */
export function scoutPitches(log, pitcherId) {
  const counts = new Map();
  let seen = 0, high = 0, low = 0, chase = 0, outside = 0, streak = 0;
  let lastType = null, lastMiss = false;
  for (let i = log.length - 1; i >= 0 && seen < 8; i--) {
    const e = log[i];
    if (e.pitcher !== pitcherId || !e.pitch?.loc) continue;
    const { type, loc } = e.pitch;
    if (!seen) {
      lastType = type;
      lastMiss = e.swing && e.outcome === 'strike';
    }
    if (streak === seen && type === lastType) streak++;
    counts.set(type, (counts.get(type) || 0) + 1);
    if (loc.y < -0.5) high++;
    if (loc.y > 0.5) low++;
    if (!loc.inZone && !e.hbp) {
      outside++;
      if (e.swing) chase++;
    }
    seen++;
  }
  // 同じ球を3連投、または直近の5/8以上を占めると打者が狙いを絞る。
  const threshold = Math.max(3, Math.ceil(seen * 5 / 8));
  const readType = streak >= 3 ? lastType : [...counts].find(([, n]) => n >= threshold)?.[0] ?? null;
  const readHeight = high >= threshold ? -1 : low >= threshold ? 1 : 0;
  return { seen, high, low, outside, chase, streak, lastType, lastMiss, readType, readHeight };
}

/** 打者が振りに来るなら誘い、見極めているならゾーンで勝負。四球のリスクも加味。 */
export function chaseAdjustment(report, balls, strikes) {
  if (balls === 3 || report.outside < 3) return 0;
  const aggression = report.chase / report.outside - 0.25;
  return aggression * (balls > strikes ? 0.16 : 0.32);
}

/** 球速差でタイミングがずれる。追い込まれると決め打ちを控え、逆を突かれても対応する。 */
export function swingRead(report, speeds, type, y, strikes) {
  const commit = strikes === 2 ? 0.55 : 1;
  const expected = report.readType;
  const delta = expected ? (speeds[type] ?? 1) - (speeds[expected] ?? 1) : 0;
  const timingScale = !expected ? 1 : 1 + commit * (expected === type ? -0.2 : 0.08);
  const height = report.readHeight;
  const onPlane = height * y > 0.5;
  return {
    timingScale,
    timingBias: delta * 1.25 * commit,
    verticalScale: height && onPlane ? 1 - 0.15 * commit : 1,
    verticalBias: onPlane ? 0 : height * 0.09 * commit,
  };
}
