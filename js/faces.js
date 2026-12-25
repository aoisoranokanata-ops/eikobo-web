/* ------------------------------------------------------------
   遠くの小さい顔を守る高画質化（書き出し）。ふつうの AI 高画質化のあと、小さい顔だけを切り出してもう一度直し、
   ぼかした覆いで戻す。大きい顔は触らない。exe の core/aifaces.py と同じ考え方。

   - 顔を探すのは YuNet（MIT、models/face_detection_yunet_2023mar.onnx、232KB）。長い辺を 1280 にして 640 四方ずつ見る。
     exe（YOLOX＋DWPose、243MB）と 61 枚で比べて、64 画素以下の 35 顔を全部見つけた（余分は 1 つ）。
   - 顔のまわりを 2 倍に広げてから、選んだ種類と「細部を残す」を半分ずつ混ぜる。
   - ちらつき対策: 1 つ前のコマで足した細部を、顔の動きの分だけずらして混ぜる（exe はオプティカルフロー、こちらは平行移動）。
     顔ごとの効き具合もなめらかに出し入れする。
   ------------------------------------------------------------ */
const Faces = (() => {
  const LIMIT = 64, EVERY = 4, SIZE = 640, STEP = 560, THR = 0.6;
  const BUCKETS = [96, 128, 192, 288, 416];
  let sess = null;

  async function session() {
    if (sess) return sess;
    const o = await AiEnhance.loadOrt();
    sess = await o.InferenceSession.create('models/face_detection_yunet_2023mar.onnx', { executionProviders: ['wasm'] });
    return sess;
  }
  async function release() { if (sess) { try { await sess.release(); } catch { /* 済み */ } } sess = null; }

  const mk = (w, h2) => { const c = document.createElement('canvas'); c.width = w; c.height = h2; return c; };
  const g2 = (c) => c.getContext('2d', { willReadFrequently: true });
  function iou(a, b) {
    const w = Math.min(a[2], b[2]) - Math.max(a[0], b[0]), h2 = Math.min(a[3], b[3]) - Math.max(a[1], b[1]);
    if (w <= 0 || h2 <= 0) return 0;
    const i = w * h2;
    return i / ((a[2] - a[0]) * (a[3] - a[1]) + (b[2] - b[0]) * (b[3] - b[1]) - i);
  }

  /** 絵（canvas）の中の顔 [[x0, y0, x1, y1, 確からしさ]] */
  async function find(cv) {
    const o = await AiEnhance.loadOrt(), s = await session();
    const r = 1280 / Math.max(cv.width, cv.height);
    const w = Math.round(cv.width * r), h2 = Math.round(cv.height * r);
    const big = mk(w, h2), g = g2(big);
    g.imageSmoothingQuality = 'high';
    g.drawImage(cv, 0, 0, w, h2);
    const out = [];
    for (let y0 = 0; y0 < Math.max(1, h2 - 80); y0 += STEP) {
      for (let x0 = 0; x0 < Math.max(1, w - 80); x0 += STEP) {
        const cw = Math.min(SIZE, w - x0), ch = Math.min(SIZE, h2 - y0);
        const px = g.getImageData(x0, y0, cw, ch).data;
        const t = new Float32Array(3 * SIZE * SIZE), N = SIZE * SIZE;
        for (let y = 0; y < ch; y++) for (let x = 0; x < cw; x++) { const p = (y * cw + x) * 4, q = y * SIZE + x; t[q] = px[p + 2]; t[N + q] = px[p + 1]; t[2 * N + q] = px[p]; }
        const d = await s.run({ [s.inputNames[0]]: new o.Tensor('float32', t, [1, 3, SIZE, SIZE]) });
        for (const st of [8, 16, 32]) {
          const n = SIZE / st, cls = d['cls_' + st].data, obj = d['obj_' + st].data, bb = d['bbox_' + st].data;
          for (let i = 0; i < n * n; i++) {
            const sc = Math.sqrt(clamp(cls[i], 0, 1) * clamp(obj[i], 0, 1));
            if (sc <= THR) continue;
            const cx = (i % n + bb[i * 4]) * st, cy = (Math.floor(i / n) + bb[i * 4 + 1]) * st;
            const bw = Math.exp(bb[i * 4 + 2]) * st, bh = Math.exp(bb[i * 4 + 3]) * st;
            out.push([(x0 + cx - bw / 2) / r, (y0 + cy - bh / 2) / r, (x0 + cx + bw / 2) / r, (y0 + cy + bh / 2) / r, sc]);
          }
        }
      }
    }
    out.sort((a, b) => b[4] - a[4]);
    const keep = [];
    for (const b of out) if (!keep.some((k) => iou(k, b) > 0.4)) keep.push(b);
    return keep;
  }

  /** 見えている向きの四角 → 回転前の絵の四角（w・h は回転前の大きさ） */
  function unrotate(b, rot, w, h2) {
    if (rot === 90) return [b[1], h2 - b[2], b[3], h2 - b[0]];
    if (rot === 180) return [w - b[2], h2 - b[3], w - b[0], h2 - b[1]];
    if (rot === 270) return [w - b[3], b[0], w - b[1], b[2]];
    return b.slice(0, 4);
  }

  /** a を b に合わせるずれ [dx, dy]（a(x) ≒ b(x + d)）。両方 s×s の明るさ */
  function shiftOf(a, b, s) {
    const R = Math.min(8, s >> 2), cost = new Map();
    const at = (dx, dy) => {
      const key = dx * 100 + dy;
      if (cost.has(key)) return cost.get(key);
      let e = 0, n = 0;
      for (let y = Math.max(0, -dy); y < Math.min(s, s - dy); y++) for (let x = Math.max(0, -dx); x < Math.min(s, s - dx); x++) { e += Math.abs(a[y * s + x] - b[(y + dy) * s + x + dx]); n++; }
      cost.set(key, e / Math.max(1, n));
      return e / Math.max(1, n);
    };
    let best = [0, 0], bc = at(0, 0) - 0.05;           // ほぼ同じなら動いていないことにする
    for (let dy = -R; dy <= R; dy++) for (let dx = -R; dx <= R; dx++) { const c = at(dx, dy); if (c < bc) { bc = c; best = [dx, dy]; } }
    const sub = (l, m, r) => { const q = l - 2 * m + r; return q > 1e-6 ? clamp((l - r) / (2 * q), -0.5, 0.5) : 0; };
    const [x, y] = best;
    if (Math.abs(x) >= R || Math.abs(y) >= R) return best;
    return [x + sub(at(x - 1, y), at(x, y), at(x + 1, y)), y + sub(at(x, y - 1), at(x, y), at(x, y + 1))];
  }
  function sample(a, n, x, y, ch, c) {
    x = clamp(x, 0, n - 1.001); y = clamp(y, 0, n - 1.001);
    const x0 = Math.floor(x), y0 = Math.floor(y), u = x - x0, v = y - y0, i = (y0 * n + x0) * ch + c;
    return (a[i] * (1 - u) + a[i + ch] * u) * (1 - v) + (a[i + n * ch] * (1 - u) + a[i + n * ch + ch] * u) * v;
  }

  class Keeper {
    constructor(kind, limit = LIMIT) {
      this.kind = kind; this.second = kind === 'light' ? 'general' : 'light'; this.limit = limit;
      this.state = new Map(); this.count = 0;
    }
    async prepare() { await session(); await AiEnhance.session(this.second); }

    /** big（src の 4 倍の canvas）の小さい顔を書き換える。f = {img, w, h, rot}、key = クリップ、t = 素材の秒 */
    async fix(f, big, key, t) {
      const src = mk(Math.round(f.w), Math.round(f.h)), sg = g2(src);
      sg.drawImage(f.img, 0, 0, src.width, src.height);
      const sm = mk(32, 18), mg = g2(sm);
      mg.drawImage(src, 0, 0, 32, 18);
      const small = mg.getImageData(0, 0, 32, 18).data;
      let st = this.state.get(key);
      let diff = 0;
      if (st) { for (let i = 0; i < small.length; i++) diff += Math.abs(small[i] - st.small[i]); diff /= small.length * 0.75; }
      const jump = !st || !(t - st.t >= 0 && t - st.t < 0.5) || diff > 22;
      if (jump) { st = { tracks: [], i: 0 }; this.state.set(key, st); }
      if (st.i % EVERY === 0) await this.detect(f, src, st.tracks, jump ? 1 : 0);
      st.t = t; st.small = small; st.i++;
      for (const tr of st.tracks.slice()) {
        tr.strength = tr.live ? Math.min(1, tr.strength + 0.34) : tr.strength - 0.34;
        if (tr.strength <= 0) { st.tracks.splice(st.tracks.indexOf(tr), 1); continue; }
        await this.one(src, big, tr);
      }
    }

    async detect(f, src, tracks, start) {
      const rot = f.rot || 0;
      let look = src;
      if (rot) {
        const side = rot === 90 || rot === 270;
        look = mk(side ? src.height : src.width, side ? src.width : src.height);
        const g = g2(look);
        g.translate(look.width / 2, look.height / 2); g.rotate(rot * Math.PI / 180);
        g.drawImage(src, -src.width / 2, -src.height / 2);
      }
      const found = await find(look);
      for (const tr of tracks) tr.live = false;
      for (const b0 of found) {
        const tall = b0[3] - b0[1], b = unrotate(b0, rot, src.width, src.height);
        let tr = null, best = 0.2;
        for (const x of tracks) { const v = iou(x.box, b); if (v > best) { best = v; tr = x; } }
        if (tr) {
          tr.live = tall <= this.limit * 1.25;          // 境目の大きさで付いたり消えたりしない
          tr.box = tr.box.map((v, i) => (v + b[i]) / 2);
        } else if (tall <= this.limit) tracks.push({ box: b, strength: start, live: true, side: 0, pg: null, pr: null });
      }
    }

    async one(src, big, tr) {
      const W = src.width, H = src.height, [x0, y0, x1, y1] = tr.box;
      const size = Math.max(x1 - x0, y1 - y0), side = Math.ceil(size * 2.2 / 8) * 8;
      if (!tr.side || Math.abs(side - tr.side) > 8) { tr.side = side; tr.pg = null; }
      const s = Math.min(tr.side, H, W), n = s * 4;
      const ax = clamp(Math.round((x0 + x1 - s) / 2), 0, W - s), ay = clamp(Math.round((y0 + y1 - s) / 2), 0, H - s);
      // 2 倍に広げ、決まった大きさの枠の真ん中へ（まわりは端の色で埋める）
      const b = BUCKETS.find((v) => v >= s * 2 + 8) || s * 2 + 8, p = (b - s * 2) >> 1;
      const u = mk(b, b), ug = g2(u);
      ug.imageSmoothingQuality = 'high';
      ug.drawImage(src, ax, ay, s, s, 0, 0, b, b);
      ug.drawImage(src, ax, ay, s, s, p, p, s * 2, s * 2);
      const got = mk(n, n), gg = g2(got);
      gg.imageSmoothingQuality = 'high';
      gg.drawImage(await AiEnhance.enhance(u, b, b, this.kind, null, true), p * 4, p * 4, n * 2, n * 2, 0, 0, n, n);
      gg.globalAlpha = 0.5;
      gg.drawImage(await AiEnhance.enhance(u, b, b, this.second, null, true), p * 4, p * 4, n * 2, n * 2, 0, 0, n, n);
      const up = mk(n, n), pg = g2(up);
      pg.imageSmoothingQuality = 'high';
      pg.drawImage(src, ax, ay, s, s, 0, 0, n, n);
      const G = gg.getImageData(0, 0, n, n).data, B = pg.getImageData(0, 0, n, n).data;
      const crop = src.getContext('2d').getImageData(ax, ay, s, s).data;
      const gray = Segments.math.grayOf(crop);
      const res = new Float32Array(n * n * 3);                    // 足した細部
      for (let i = 0, q = 0; i < n * n * 4; i += 4, q += 3) for (let c = 0; c < 3; c++) res[q + c] = G[i + c] - B[i + c];
      if (tr.pg && tr.pg.length === gray.length) {
        const [dx, dy] = shiftOf(gray, tr.pg, s);
        // 絵が合っている所ほど前のコマの細部を使う（合わない所 = 口・目が動いた所は今のコマ）
        const e = new Float32Array(s * s), w = new Float32Array(s * s);
        for (let y = 0; y < s; y++) for (let x = 0; x < s; x++) e[y * s + x] = Math.abs(sample(tr.pg, s, x + dx, y + dy, 1, 0) - gray[y * s + x]);
        for (let y = 0; y < s; y++) for (let x = 0; x < s; x++) {
          let v = 0, k = 0;
          for (let j = -3; j <= 3; j++) for (let i = -3; i <= 3; i++) { const yy = y + j, xx = x + i; if (yy < 0 || xx < 0 || yy >= s || xx >= s) continue; const g = Math.exp(-(i * i + j * j) / 4.5); v += e[yy * s + xx] * g; k += g; }
          w[y * s + x] = 0.6 * Math.exp(-((v / k / 7) ** 2));
        }
        for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
          const k = sample(w, s, (x + 0.5) / 4 - 0.5, (y + 0.5) / 4 - 0.5, 1, 0);
          if (k < 0.01) continue;
          const q = (y * n + x) * 3;
          for (let c = 0; c < 3; c++) res[q + c] = res[q + c] * (1 - k) + sample(tr.pr, n, x + dx * 4, y + dy * 4, 3, c) * k;
        }
      }
      tr.pg = gray; tr.pr = res;
      // 覆い: 顔＋髪のまわりまで、縁をぼかす（だ円の外側へなめらかに 0 へ）
      const cx = ((x0 + x1) / 2 - ax) * 4, cy = ((y0 + y1) / 2 - ay) * 4;
      const rx = ((x1 - x0) / 2 + size * 0.28) * 4, ry = ((y1 - y0) / 2 + size * 0.28) * 4, soft = Math.max(1, size * 0.09) * 4 * 1.8;
      const bg = big.getContext('2d'), im = bg.getImageData(ax * 4, ay * 4, n, n), D = im.data;
      for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
        const ex = (x - cx) / rx, ey = (y - cy) / ry, d = (Math.hypot(ex, ey) - 1) * Math.min(rx, ry);
        const v = clamp(0.5 - d / (2 * soft), 0, 1), m = v * v * (3 - 2 * v) * tr.strength;
        if (m <= 0) continue;
        const i = (y * n + x) * 4, q = (y * n + x) * 3;
        for (let c = 0; c < 3; c++) D[i + c] = D[i + c] * (1 - m) + (B[i + c] + res[q + c]) * m;
      }
      bg.putImageData(im, ax * 4, ay * 4);
      this.count++;
    }
  }

  return { Keeper, find, release, LIMIT, _internal: { shiftOf, unrotate, iou } };
})();
