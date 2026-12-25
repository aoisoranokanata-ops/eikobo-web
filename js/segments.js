/* ------------------------------------------------------------
   つないだ生成動画を調べる（exe の core/extend.py・core/matchcolor.py・ops.analyze_segments の移植）
   - 頭と尻の破綻しやすいコマ（急に絵が変わる・同じコマの繰り返し・ぼけ）
   - 前のクリップとの色の差と、そろえる曲線（grade.match。R・G・B ごとに 17 点）
   - 続きを作るのに向く所（動きが少なく、ぼけていないコマ）→ PNG か末尾 22 コマの動画で渡す
   計算（math）は node tools/test_segments.cjs で exe と突き合わせる。
   ------------------------------------------------------------ */
const Segments = (() => {
  const OVERLAP = 22;            // 末尾を渡す時の重なり（夢工房と同じコマ数）
  const SAME_SCENE = 0.6;
  const KNOTS = Array.from({ length: 17 }, (_, i) => i * 255 / 16);

  // ---- 計算 -------------------------------------------------------------------------
  function median(a) {
    const s = Array.from(a).sort((x, y) => x - y), n = s.length;
    return n ? (n % 2 ? s[(n - 1) / 2] : (s[n / 2 - 1] + s[n / 2]) / 2) : 0;
  }
  const refl = (i, n) => (n === 1 ? 0 : i < 0 ? -i : i >= n ? 2 * n - 2 - i : i);   // 端は折り返し（端の画素は 1 回）

  /** 鮮明さ = ラプラシアンの分散 */
  function sharpness(g, w, h) {
    let sum = 0, sq = 0;
    for (let y = 0; y < h; y++) {
      const up = refl(y - 1, h) * w, dn = refl(y + 1, h) * w, r = y * w;
      for (let x = 0; x < w; x++) {
        const v = g[up + x] + g[dn + x] + g[r + refl(x - 1, w)] + g[r + refl(x + 1, w)] - 4 * g[r + x];
        sum += v; sq += v * v;
      }
    }
    const n = w * h, m = sum / n;
    return sq / n - m * m;
  }
  function absdiff(a, b) {
    let s = 0;
    for (let i = 0; i < a.length; i++) s += Math.abs(a[i] - b[i]);
    return s / a.length;
  }
  /** RGBA → 明るさ（8bit） */
  function grayOf(px) {
    const g = new Uint8Array(px.length / 4);
    for (let i = 0, p = 0; i < g.length; i++, p += 4) g[i] = (px[p] * 9798 + px[p + 1] * 19235 + px[p + 2] * 3735 + 16384) >> 15;
    return g;
  }

  /** 頭と尻の切った方がよいコマ数。m = {motion, sharp} */
  function badEdges(m, limit = 8) {
    const n = m.motion.length;
    const out = { head: 0, tail: 0, why_head: '', why_tail: '' };
    if (n < 12) return out;
    const k = Math.min(limit, Math.floor(n / 4));
    const mid = m.motion.slice(k, n - k);
    const mo = median(mid), sh = median(m.sharp.slice(k, n - k));
    const hi = Math.max(mo * 4, mo + 6 * median(mid.map((v) => Math.abs(v - mo))) + 1.5);
    const still = mo > 0.6 ? mo * 0.05 : -1;
    const why = (i, jump) => (jump > hi ? '急に絵が変わる' : jump <= still ? '同じコマの繰り返し' : m.sharp[i] < sh * 0.45 ? 'ぼけ・崩れ' : '');
    for (let i = 0; i < k; i++) { const w = why(i, m.motion[i + 1]); if (w) { out.head = i + 1; out.why_head = w; } }
    for (let i = 0; i < k; i++) { const j = n - 1 - i, w = why(j, m.motion[j]); if (w) { out.tail = i + 1; out.why_tail = w; } }
    return out;
  }

  /** 続きを作るのに向くコマを良い順に [{index, score, motion, note}] */
  function suggestPoints(m, fps, tailCut = 0, count = 3, win = 2.5) {
    const all = m.motion.length, n = all - tailCut;
    if (n < 4) return [];
    const i0 = Math.max(2, n - Math.round(win * fps));
    const mo = m.motion.map((_, i) => { let s = 0; for (let d = -2; d <= 2; d++) s += m.motion[clamp(i + d, 0, all - 1)]; return s / 5; });
    const refM = median(m.motion.slice(0, n)) + 0.15, refS = median(m.sharp.slice(0, n)) + 1e-6;
    const score = [];
    for (let i = 0; i < n; i++) score.push(0.6 / (1 + mo[i] / refM) + 0.3 * clamp(m.sharp[i] / refS, 0, 1.25) / 1.25 + 0.1 * i / (n - 1));
    const out = [];
    for (const i of score.map((_, j) => j).sort((a, b) => score[b] - score[a])) {
      if (i < i0 || out.some((o) => Math.abs(i - o.index) < 0.3 * fps)) continue;
      const r = mo[i] / refM;
      out.push({ index: i, score: score[i], motion: mo[i], note: (r < 0.35 ? 'ほぼ止まっている' : r < 0.8 ? '動きが少ない' : '動きは普通') + (m.sharp[i] > refS * 0.8 ? '' : '・少しぼけ') });
      if (out.length >= count) break;
    }
    return out;
  }

  // 絵は {w, h, px: RGBA}
  function hist(imgs) {
    const out = [new Float64Array(256), new Float64Array(256), new Float64Array(256)];
    for (const im of imgs) for (let p = 0; p < im.px.length; p += 4) for (let c = 0; c < 3; c++) out[c][im.px[p + c]]++;
    return out;
  }
  /** numpy の interp と同じ（xp は増えていく並び、同じ値の続きは最後を使う） */
  function interp(x, xp, fp) {
    const n = xp.length;
    if (x < xp[0]) return fp[0];
    if (x >= xp[n - 1]) return fp[n - 1];
    let lo = 0, hi = n - 1;
    while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (xp[mid] <= x) lo = mid; else hi = mid; }
    return fp[lo] + (fp[lo + 1] - fp[lo]) * (x - xp[lo]) / (xp[lo + 1] - xp[lo]);
  }
  /** src の絵を ref の色に合わせる曲線 */
  function curve(src, ref) {
    const hs = hist(src), hr = hist(ref), X = Array.from({ length: 256 }, (_, i) => i);
    const cum = (v) => { let s = 0; const o = Array.from(v, (x) => (s += x)); return o.map((x) => x / s); };
    const q = Array.from({ length: 50 }, (_, i) => 0.01 + 0.98 * i / 49);
    return [0, 1, 2].map((c) => {
      const cs = cum(hs[c]), cr = cum(hr[c]);
      const a = q.map((x) => interp(x, cs, X)), b = q.map((x) => interp(x, cr, X)), diff = b.map((v, i) => v - a[i]);
      let last = 0;
      return KNOTS.map((K) => {
        let sw = 0, sd = 0;
        for (let i = 0; i < 50; i++) { const w = Math.exp(-0.5 * ((K - a[i]) / 18) ** 2); sw += w; sd += w * diff[i]; }
        let d = sw < 1e-3 ? interp(K, a, diff) : sd / sw;
        d *= clamp(Math.min(K / 24, (255 - K) / 24), 0.35, 1);          // 真っ黒・真っ白は動かしすぎない
        last = Math.max(last, clamp(K + clamp(d, -40, 40), 0, 255));
        return Math.round(last * 10) / 10;
      });
    });
  }
  function applyCurve(im, m) {
    const t = Grade.matchTables(m);
    if (!t) return im;
    const px = new Uint8ClampedArray(im.px);
    for (let p = 0; p < px.length; p += 4) for (let c = 0; c < 3; c++) px[p + c] = t[c][px[p + c]];
    return { w: im.w, h: im.h, px };
  }
  /** 面積で平均して縮める */
  function areaResize(src, w, h, W, H) {
    const pass = (s, n, m, stride, step, lines) => {
      const o = new Float64Array(m * lines), k = n / m;
      for (let i = 0; i < m; i++) {
        const a = i * k, b = Math.min(n, a + k);
        for (let x = Math.floor(a); x < Math.ceil(b - 1e-9); x++) {
          const wt = (Math.min(b, x + 1) - Math.max(a, x)) / (b - a);
          for (let l = 0; l < lines; l++) o[l * m + i] += s[l * stride + x * step] * wt;
        }
      }
      return o;
    };
    const rows = pass(src, w, W, w, 1, h);                  // h × W
    const cols = pass(rows, h, H, 1, W, W);                 // W × H（縦横が入れ替わった並び）
    const out = new Float64Array(W * H);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) out[y * W + x] = Math.round(cols[x * H + y]);
    return out;
  }
  function blur1(a, w, h) {
    const k = [];
    for (let i = -4; i <= 4; i++) k.push(Math.exp(-i * i / 2));
    const s = k.reduce((x, y) => x + y, 0);
    const t = new Float64Array(w * h), o = new Float64Array(w * h);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) for (let i = -4; i <= 4; i++) t[y * w + x] += a[y * w + refl(x + i, w)] * k[i + 4] / s;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) for (let i = -4; i <= 4; i++) o[y * w + x] += t[refl(y + i, h) * w + x] * k[i + 4] / s;
    return o;
  }
  /** 構図の近さ（−1〜1、明るさの違いは無視） */
  function similarity(a, b) {
    const [x, y] = [a, b].map((im) => blur1(areaResize(grayOf(im.px), im.w, im.h, 48, 27), 48, 27));
    const mx = x.reduce((s, v) => s + v, 0) / x.length, my = y.reduce((s, v) => s + v, 0) / y.length;
    let xy = 0, xx = 0, yy = 0;
    for (let i = 0; i < x.length; i++) { const p = x[i] - mx, q = y[i] - my; xy += p * q; xx += p * p; yy += q * q; }
    return xy / Math.max(1e-6, Math.sqrt(xx * yy));
  }
  /** 色の差（各色の平均の差の大きさ） */
  function difference(a, b) {
    const mean = (imgs) => {
      const o = [0, 0, 0];
      for (const im of imgs) { const s = [0, 0, 0]; for (let p = 0; p < im.px.length; p += 4) for (let c = 0; c < 3; c++) s[c] += im.px[p + c]; for (let c = 0; c < 3; c++) o[c] += s[c] / (im.px.length / 4) / imgs.length; }
      return o;
    };
    const x = mean(a), y = mean(b);
    return Math.max(...x.map((v, i) => Math.abs(v - y[i])));
  }
  function match(prevTail, nextHead) {
    const sim = similarity(prevTail[prevTail.length - 1], nextHead[0]);
    const before = difference(prevTail, nextHead);
    const out = { curve: null, before, after: before, similarity: sim };
    if (sim < SAME_SCENE) { out.note = '別の場面なので直しません'; return out; }
    const m = curve(nextHead, prevTail);
    const after = difference(prevTail, nextHead.map((i) => applyCurve(i, m)));
    if (after >= before - 0.3) { out.note = '色ずれはありません'; return out; }
    out.curve = m; out.after = after;
    return out;
  }

  // ---- 素材のコマ ---------------------------------------------------------------------
  /** 見えている向きで、幅 W（省略で元の大きさ）の canvas に描く */
  function upright(f, W, cv) {
    const side = f.rot === 90 || f.rot === 270;
    const w0 = side ? f.h : f.w, h0 = side ? f.w : f.h;
    const w = W ? Math.min(W, w0) >> 1 << 1 : w0, hh = W ? Math.max(2, Math.round(w * h0 / w0 / 2) * 2) : h0;
    cv = cv || document.createElement('canvas');
    if (cv.width !== w || cv.height !== hh) { cv.width = w; cv.height = hh; }
    const g = cv.getContext('2d', { willReadFrequently: !!W });
    g.setTransform(w / w0, 0, 0, hh / h0, w / 2, hh / 2);
    if (f.rot) g.rotate(f.rot * Math.PI / 180);
    g.imageSmoothingQuality = 'high';
    g.drawImage(f.img, -f.w / 2, -f.h / 2, f.w, f.h);
    return cv;
  }
  const pixels = (cv) => ({ w: cv.width, h: cv.height, px: cv.getContext('2d').getImageData(0, 0, cv.width, cv.height).data });
  const midOf = (t, fps) => (Math.floor(t * fps + 0.25) + 0.5) / fps;        // 時刻 t のコマの真ん中

  function targets(P, ids) {
    const ok = (c) => c.media && P.media[c.media] && P.media[c.media].kind === 'video' && Proj.track(P, c.track).kind === 'video';
    let list = ids.map((id) => P.clips[id]).filter((c) => c && ok(c));
    if (!list.length) {
      const t = P.tracks.find((x) => x.kind === 'video' && Object.values(P.clips).some((c) => c.track === x.id && ok(c)));
      if (t) list = Object.values(P.clips).filter((c) => c.track === t.id && ok(c));
    }
    return list.sort((a, b) => a.start - b.start);
  }

  /** 素材の時刻 → タイムラインのコマ */
  function frameAt(P, c, t) {
    let lo = c.start, hi = Proj.end(c) - 1;
    while (lo < hi) { const m = (lo + hi) >> 1; if (Proj.srcAt(P, c, m) >= t - 1e-4) hi = m; else lo = m + 1; }
    return lo;
  }

  async function analyze(P, clips, step, cancelled) {
    const F = Proj.fps(P), out = [];
    let prev = null;
    for (let ci = 0; ci < clips.length; ci++) {
      const c = clips[ci], m = P.media[c.media], fps = m.fps || 30;
      const r = await Decode.reader(c.media, Media.rec(c.media) || m);
      if (!r) throw new Error(`素材が見つかりません: ${m.name}`);
      try {
        const i0 = Math.round(c.src_in * fps);
        const i1 = Math.max(i0 + 1, Math.round(Math.min(m.duration || 1e9, c.src_in + Proj.srcOff(c, c.duration, F)) * fps));
        const ms = { motion: [], sharp: [] };
        const heads = [], n = i1 - i0;
        let last = [], pg = null, cv = null;
        const small = document.createElement('canvas');
        for (let i = 0; i < n; i++) {
          if (cancelled()) throw new Error('cancel');
          const f = await r.frameAt((i0 + i + 0.5) / fps);
          if (!f) break;
          cv = upright(f, 320, cv);
          const im = pixels(cv), g = grayOf(im.px);
          ms.sharp.push(sharpness(g, im.w, im.h));
          ms.motion.push(pg ? absdiff(g, pg) : 0);
          pg = g;
          // 色を比べるコマ（頭と尻は切る分だけずれるので、12 コマずつ持っておく）
          if (i < 12 || i >= n - 12) {
            const p2 = pixels(upright(f, 480, small));
            if (i < 12) heads.push(p2);
            if (i >= n - 12) last.push(p2);
          }
          if (i % 6 === 0) step((ci + i / n) / clips.length, `${ci + 1} / ${clips.length}　${c.name || m.name}`);
        }
        const cnt = ms.motion.length;
        if (!cnt) throw new Error(`読めません: ${m.name}`);
        if (cnt > 1) ms.motion[0] = ms.motion[1];
        const e = badEdges(ms), k = F / fps / c.speed;
        const d = { clip: c.id, name: c.name || m.name, start: c.start, end: Proj.end(c), head: Math.round(e.head * k), tail: Math.round(e.tail * k), why_head: e.why_head, why_tail: e.why_tail, points: [] };
        for (const q of suggestPoints(ms, fps, e.tail)) d.points.push({ ...q, time: (i0 + q.index) / fps, frame: frameAt(P, c, (i0 + q.index) / fps) });
        d.points.push({ time: (i0 + cnt - 1 - e.tail) / fps, frame: d.end - 1 - d.tail, note: '最後のコマ' });
        for (const q of d.points) { const f = await r.frameAt((Math.round(q.time * fps) + 0.5) / fps); if (f) q.thumb = upright(f, 240).toDataURL('image/jpeg', 0.8); }
        const hs = heads.slice(e.head, e.head + 4), ts = last.slice(Math.max(0, last.length - e.tail - 4), last.length - e.tail);
        let now = (c.grade || {}).match || null;
        if (prev && prev.end === c.start && prev.tails.length && hs.length) {
          d.color = match(prev.tails.map((x) => applyCurve(x, prev.curve)), hs);
          now = d.color.curve;                         // 次のクリップは、直した後の色に合わせる
        }
        prev = { end: d.end, curve: now, tails: ts };
        out.push(d);
      } finally { r.close(); }
    }
    return out;
  }

  const same = (P, d) => { const c = P.clips[d.clip]; return c && c.start === d.start && Proj.end(c) === d.end; };
  function trimEdges(P, info) {
    if (!info.every((d) => same(P, d))) throw new Error('調べた後にタイムラインが変わりました。もう一度調べてください');
    const ranges = [];
    for (const d of info) { if (d.head) ranges.push([d.start, d.start + d.head]); if (d.tail) ranges.push([d.end - d.tail, d.end]); }
    if (ranges.length) Proj.rippleDeleteRanges(P, ranges);
    return ranges.reduce((s, [a, b]) => s + b - a, 0);
  }
  function matchColors(P, info) {
    let n = 0;
    for (const d of info) {
      const c = P.clips[d.clip];
      if (!c || !d.color) continue;
      const g = { ...(c.grade || {}) };
      delete g.match;
      if (d.color.curve) { g.match = d.color.curve; n++; }
      c.grade = Object.keys(g).length ? g : null;
    }
    return n;
  }

  // ---- 書き出し -----------------------------------------------------------------------
  const base = (m) => Exporter.safeName(m.name.replace(/\.[^.]+$/, ''));

  /** 素材の t 秒のコマを、元の大きさのまま PNG に（次の生成の最初の画像） */
  async function saveFrame(P, c, t) {
    const m = P.media[c.media], pb = progressBox('コマを取り出しています');
    let file = null;
    try {
      const r = await Decode.reader(c.media, Media.rec(c.media) || m);
      if (!r) throw new Error('素材が見つかりません');
      try {
        const f = await r.frameAt(midOf(t, m.fps || 30));
        if (!f) throw new Error('コマを読めません');
        const blob = await new Promise((res) => upright(f, 0).toBlob(res, 'image/png'));
        if (!blob) throw new Error('画像にできませんでした');
        file = new File([blob], `${base(m)}_${t.toFixed(2)}秒.png`, { type: 'image/png' });
      } finally { r.close(); }
    } finally { pb.close(); }
    await offerFile(file, '次の生成の最初の画像に使えます（元の大きさのまま）。', 'img');
  }

  /** t 秒のコマまでの最後の 22 コマを、元の大きさ・fps の動画に */
  async function saveTail(P, c, t) {
    const m = P.media[c.media], fps = m.fps || 30;
    const i1 = Math.floor(t * fps + 0.25), i0 = Math.max(Math.round(c.src_in * fps), i1 - OVERLAP + 1);
    const q = Proj.create('tail');
    q.media[m.id] = JSON.parse(JSON.stringify(m));
    const even = (v) => Math.max(2, Math.floor(v / 2) * 2);
    q.width = even(m.width); q.height = even(m.height);
    Proj.setFps(q, ...App.nearestFps(fps));
    const n = i1 - i0 + 1;
    for (const x of Proj.insertMedia(q, q.media[m.id], 0)) { x.src_in = i0 / fps; x.duration = n; x.fit = 'fill'; }
    const file = await Engine.withProject(q, () => Exporter.run(q, {
      a: 0, b: n, width: q.width, height: q.height, subtitles: false, ai: null, quiet: true, title: '末尾を書き出しています',
      bitrate: Exporter.bitrateFor('high', q.width, q.height, fps) * 2, name: `${base(m)}_末尾${n}コマ`,
    }));
    if (file) await offerFile(file, `最後の ${n} コマ（${q.width}×${q.height}）です。動きもつながりやすくなります。`, 'video');
  }

  // ---- 画面 -------------------------------------------------------------------------
  async function open(P, ids) {
    let info = null, scope = ids;
    const list = h('div', { class: 'seg-list' }), note = h('p', { class: 'hint' });
    const scan = async (msg) => {
      const clips = targets(P, scope);
      if (!clips.length) { toast('動画のクリップがありません'); return; }
      let stop = false;
      const pb = progressBox('つなぎ目を調べています', () => { stop = true; });
      try {
        info = await analyze(P, clips, (r, s) => pb.set(s, r), () => stop);
        note.textContent = msg || `${info.length} 個を調べました。`;
      } catch (err) {
        if (err.message !== 'cancel') { console.error(err); note.textContent = '調べられませんでした: ' + err.message; }
      } finally { pb.close(); }
      fill();
    };
    const guard = async (fn) => { try { await fn(); } catch (err) { if (err.message !== 'cancel') { console.error(err); toast(err.message || String(err), 4000); } } };
    const trimBtn = h('button', { onclick: () => {
      let n = 0;
      if (App.edit('頭と尻のコマを切る', () => { n = trimEdges(P, info); })) scan(`${n} コマ切って詰めました（取り消しできます）。`);
    } }, '頭と尻のコマを切って詰める');
    const colorBtn = h('button', { onclick: () => {
      let n = 0;
      if (App.edit('つなぎ目の色合わせ', () => { n = matchColors(P, info); })) note.textContent = `${n} 個のクリップの色を、前のクリップに合わせました（調整の「色」で外せます）。`;
      colorBtn.disabled = true;
    } }, '色をそろえる');
    const edge = (n, w) => (n ? `${n} コマ（${w}）` : 'なし');
    function fill() {
      list.textContent = '';
      trimBtn.disabled = !info || !info.some((d) => d.head || d.tail);
      colorBtn.disabled = !info || !info.some((d) => d.color && d.color.curve);
      for (const d of info || []) {
        const c = d.color;
        const pts = h('div', { class: 'seg-points' });
        const acts = h('div', { class: 'insp-buttons' });
        const pick = (q, el) => {
          $$('.on', pts).forEach((x) => x.classList.remove('on'));
          el.classList.add('on');
          App.seek(q.frame);
          acts.textContent = '';
          acts.append(
            h('button', { onclick: () => guard(() => saveFrame(P, P.clips[d.clip], q.time)) }, 'このコマを画像で保存'),
            h('button', { onclick: () => guard(() => saveTail(P, P.clips[d.clip], q.time)) }, `ここまでの ${OVERLAP} コマを動画で保存`));
        };
        for (const q of d.points) {
          const b = h('button', { class: 'seg-point', onclick: () => pick(q, b) }, q.thumb ? h('img', { src: q.thumb, alt: '' }) : null, h('span', null, fmtTC(q.frame, Proj.fps(P))), h('small', null, q.note));
          pts.append(b);
        }
        list.append(h('div', { class: 'seg-item' },
          h('div', { class: 'seg-name' }, d.name),
          h('div', { class: 'seg-facts' },
            h('span', null, `頭で切る: ${edge(d.head, d.why_head)}`), h('span', null, `尻で切る: ${edge(d.tail, d.why_tail)}`),
            c ? h('span', null, '前との色の差: ' + (c.curve ? `${c.before.toFixed(0)} → ${c.after.toFixed(0)} に直せます` : c.note)) : null),
          h('small', { class: 'hint' }, '続きを作るのに向く所（選ぶと書き出せます）'), pts, acts));
      }
    }
    fill();
    const body = h('div', null,
      h('p', { class: 'hint' }, 'AI で作った短い動画をつないだ時の、切った方がよいコマ・色のずれ・続きを作るのに向く所を調べます（選んだクリップ。無ければ一番下の映像トラック全部）。'),
      h('div', { class: 'insp-buttons' }, h('button', { class: 'primary', onclick: () => scan() }, '調べる'), trimBtn, colorBtn), note, list);
    const done = showDialog({ title: 'つなぎ目を調べる', body, wide: true, buttons: [{ label: '閉じる', value: null }] });
    await scan();
    return done;
  }

  return { open, analyze, saveFrame, saveTail, trimEdges, matchColors, targets, math: { sharpness, absdiff, grayOf, badEdges, suggestPoints, curve, applyCurve, similarity, difference, match } };
})();

if (typeof module !== 'undefined') module.exports = Segments;
