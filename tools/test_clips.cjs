// 速度の変化・つなぎ目の調べ・色合わせ・SNS の形を exe と突き合わせる
//   python -X utf8 tools/clips_expect.py > tools/fixtures/clips_expect.json && node tools/test_clips.cjs
const fs = require('fs'), path = require('path'), vm = require('vm'), assert = require('assert');
let n = 0;
const ctx = { console, clamp: (v, a, b) => Math.min(b, Math.max(a, v)), uid: (p = '') => p + (++n).toString(36), document: { createElement: () => ({}) }, Store: {} };
vm.createContext(ctx);
for (const f of ['keyframes', 'project', 'grade', 'telop', 'segments', 'sns', 'genmeta']) vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'js', f + '.js'), 'utf8'), ctx);
const { Proj, Grade, Segments, Sns, GenMeta } = vm.runInContext('({ Proj, Grade, Segments, Sns, GenMeta })', ctx);
const exp = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'clips_expect.json'), 'utf8'));
let ok = 0, bad = 0;
const t = (name, fn) => { try { fn(); ok++; } catch (e) { bad++; console.log('NG', name, String(e.message).slice(0, 400)); } };
const plain = (v) => JSON.parse(JSON.stringify(v));
function near(a, b, tol, at = '') {
  if (typeof b === 'number') { assert.ok(Math.abs(a - b) <= tol, `${at}: ${a} ≠ ${b}`); return; }
  if (b && typeof b === 'object') { assert.deepStrictEqual(Object.keys(a || {}).sort(), Object.keys(b).sort(), at); for (const k of Object.keys(b)) near(a[k], b[k], tol, at + '.' + k); return; }
  assert.strictEqual(a === undefined ? null : a, b, at);
}
function fresh() {
  const p = Proj.create('t');
  p.media.mv = { id: 'mv', name: 'mv.mp4', kind: 'video', duration: 10, fps: 30, width: 1280, height: 720, has_video: true, has_audio: true };
  p.media.im = { id: 'im', name: 'a.jpg', kind: 'image', duration: 0, width: 1000, height: 1500, has_video: false, has_audio: false };
  return p;
}
const dump = (p) => plain(Object.values(p.clips).sort((a, b) => p.tracks.findIndex((x) => x.id === a.track) - p.tracks.findIndex((x) => x.id === b.track) || a.start - b.start)
  .map((c) => [Proj.track(p, c.track).name, c.start, c.duration, c.src_in, c.speed, c.speed_end, Proj.srcOut(p, c), c.keys]));
const byTrack = (rows) => rows.slice().sort((a, b) => (a[0] < b[0] ? 1 : a[0] > b[0] ? -1 : a[1] - b[1]));

for (const r of exp.ramps) {
  const p = fresh();
  const [v] = Proj.insertMedia(p, p.media.mv, 0);
  Proj.insertMedia(p, p.media.mv, 300);
  v.keys = { scale: [[0, 1, 'linear'], [200, 2, 'linear']] };
  Proj.setSpeedRamp(p, v, Proj.SPEED_RAMPS[r.preset][1]);
  t(r.preset + ' 速度の変化', () => near(byTrack(dump(p)), byTrack(r.after), 1e-6));
  Proj.rippleDeleteRanges(p, [[40, 55], [130, 160]]);
  t(r.preset + ' 詰めて削除', () => near(byTrack(dump(p)), byTrack(r.ripple), 1e-6));
  Proj.splitAt(p, 77);
  t(r.preset + ' 分割', () => { near(byTrack(dump(p)), byTrack(r.split), 1e-6); assert.strictEqual(Proj.checkOverlaps(p).length, 0); });
}
exp.edges.forEach((e, i) => {
  const m = { motion: e.motion, sharp: e.sharp };
  t('頭と尻 ' + i, () => near(plain(Segments.math.badEdges(m)), e.edges, 0));
  t('続きに向く所 ' + i, () => {
    const got = plain(Segments.math.suggestPoints(m, e.fps, e.edges.tail));
    assert.deepStrictEqual(got.map((x) => [x.index, x.note]), e.points.map((x) => [x.index, x.note]));
  });
});
exp.match.forEach((m, i) => {
  const im = (v) => { const px = new Uint8ClampedArray(m.w * m.h * 4); for (let k = 0; k < m.w * m.h; k++) { for (let c = 0; c < 3; c++) px[k * 4 + c] = v[k * 3 + c]; px[k * 4 + 3] = 255; } return { w: m.w, h: m.h, px }; };
  const a = im(m.a), b = im(m.b), r = Segments.math.match([a, a], [b]);
  t('構図の近さ ' + i, () => near(r.similarity, m.similarity_raw, 0.003));
  t('色の差 ' + i, () => near(r.before, m.difference, 1e-6));
  t('色合わせ ' + i, () => { assert.strictEqual(!!r.curve, !!m.curve); if (m.curve) near(plain(r.curve), m.curve, 0.1001); else assert.strictEqual(r.note, m.note); });
  if (m.table) t('色合わせの表 ' + i, () => { const tb = Grade.matchTables(m.curve); m.table.forEach((row, v) => row.forEach((x, c) => assert.ok(Math.abs(tb[c][v] - x) <= 0, `${v}/${c}: ${tb[c][v]} ${x}`))); });
});
for (const s of exp.sns) {
  t(`SNS ${s.mode} ${s.W}x${s.H}`, () => {
    const p = fresh();
    const [a] = Proj.insertMedia(p, p.media.mv, 0);
    Object.assign(a, { scale: 1.2, pos_x: 30, pos_y: -40, keys: { pos_x: [[0, 0, 'linear'], [50, 100, 'ease']], scale: [[0, 1, 'linear'], [50, 1.5, 'linear']] } });
    const [b] = Proj.insertMedia(p, p.media.im, 300);
    b.fit = 'fill';
    for (const x of s.subs) Proj.insertSubtitle(p, 10, x);
    p.subtitle_style = plain(s.style0);
    Sns.reframe(p, s.W, s.H, s.mode, s.shift);
    near(plain([a, b].map((c) => [c.scale, c.pos_x, c.pos_y, c.keys])), s.clips, 1e-6);
    near(plain(p.subtitle_style), s.style, 1e-6);
    assert.strictEqual(p.backdrop, s.backdrop);
  });
}
t('生成の条件', () => {
  const g = GenMeta.normalize({ family: 'h3', label: '夢', request: { prompt: 'a cat', seed: 0, seconds: 5, width: 864, height: 480 } });
  assert.deepStrictEqual(plain(g), { app: '夢工房', family: 'h3', label: '夢', prompt: 'a cat', seed: 0, width: 864, height: 480, seconds: 5 });
  assert.strictEqual(GenMeta.normalize({ prompt: 'x' }), null);
});
console.log(ok, '件合格', bad, '件不合格');
process.exit(bad ? 1 : 0);
