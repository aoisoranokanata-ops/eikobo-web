/* ------------------------------------------------------------
   SNS 向けの書き出し: 画面の大きさ・長さの上限・音量の決まり（assets/export_presets.json = exe と同じ）と、画面の形の変更。
   reframe は書き出し用の写しに掛ける（作品は変えない）。exe の core/sns.py の移植。
   ------------------------------------------------------------ */
const Sns = (() => {
  const MODES = { fill: '画面いっぱい（端は切れる）', blur: '全体を入れる（余白はぼかし）', fit: '全体を入れる（余白は黒）' };
  let list = [], loading = null;
  const load = () => (loading = loading || fetch('./assets/export_presets.json').then((r) => r.json()).then((v) => (list = v)));
  const get = (id) => list.find((x) => x.id === id) || null;

  /** 作品と違う形か（縦横比の差が 1% 未満なら大きさだけの違い） */
  const reshapes = (P, w, h2) => Math.abs(w * P.height / (h2 * P.width) - 1) >= 0.01;
  function shapeName(w, h2) {
    const r = w / h2;
    const [n, v] = [['16x9', 16 / 9], ['9x16', 9 / 16], ['1x1', 1], ['4x5', 0.8], ['4x3', 4 / 3], ['3x4', 0.75], ['21x9', 21 / 9]].sort((a, b) => Math.abs(a[1] - r) - Math.abs(b[1] - r))[0];
    return Math.abs(v - r) < 0.02 ? n : `${w}x${h2}`;
  }

  function scaleClip(c, k, sx, sy, ox, oy) {
    c.scale *= k;
    c.pos_x = c.pos_x * sx + ox; c.pos_y = c.pos_y * sy + oy;
    if (!c.keys) return;
    const fn = { scale: (v) => v * k, pos_x: (v) => v * sx + ox, pos_y: (v) => v * sy + oy };
    const keys = { ...c.keys };
    for (const n of Object.keys(fn)) if (keys[n]) keys[n] = keys[n].map((x) => [x[0], fn[n](x[1]), ...x.slice(2)]);
    c.keys = keys;
  }

  /** 文字は、画面の幅に対して少し大きめ（縦長の画面で読めるように）、ただし幅の 92% まで */
  function textClip(c, w0, h0, W, H) {
    const big = Math.max(c.scale, ...((c.keys || {}).scale || []).map((x) => x[1]));
    const fit = Math.min(W / w0, H / h0);
    let want = Math.max(fit, Math.sqrt(fit * Math.min(1, W / h0)));
    const st = { ...Telop.defaultTextStyle(), ...(c.style || {}) };
    try { want = Math.min(want, W * 0.92 / Math.max(1, TextRender.render(c.text, st, h0 / 1080 * Math.max(0.01, big)).width)); } catch { want = fit; }
    scaleClip(c, want * h0 / H, W / w0, H / h0, 0, 0);          // 描く時は 高さ/1080 が掛かる
    if (c.style && c.style.anchor) c.style = { ...c.style, margin_x: Number(c.style.margin_x ?? 80) * (W / w0) * h0 / H, margin_y: Number(c.style.margin_y ?? 60) };
  }

  function subtitles(P, w0, h0, W, H) {
    const subs = Proj.subtitleClips(P);
    const st = { ...(P.subtitle_style || Telop.defaultSubtitleStyle()) };
    let widest = 1;
    for (const c of subs) {
      const size = Number(Telop.clipSubtitleStyle(P, c).size || 54);
      for (const line of c.text.split('\n')) {
        let n = 0;
        for (const x of line) n += x.codePointAt(0) > 0x2E80 ? 1 : 0.56;
        widest = Math.max(widest, n * size * h0 / 1080);
      }
    }
    const k = Math.min(1, W * 0.9 / widest) * h0 / H;          // 元と同じ画素の大きさを、幅に収まる所まで
    const tall = H > W;
    st.size = Math.max(8, (st.size || 54) * k);
    st.outline = (st.outline ?? 5) * k;
    if (tall) st.margin = Math.max(Number(st.margin ?? 60), 1080 * 0.17);      // 下は SNS の題名やボタンが重なる
    if (st.speakers) {
      st.speakers = Object.fromEntries(Object.entries(st.speakers).map(([n, v]) => [n, {
        ...v, ...('size' in v ? { size: v.size * k } : {}), ...(tall ? { margin: Math.max(Number(v.margin ?? 50), 1080 * 0.12) } : {}) }]));
    }
    P.subtitle_style = st;
    for (const c of subs) if (c.style && 'size' in c.style) c.style = { ...c.style, size: c.style.size * k };
  }

  /** P（写し）の画面を W×H にする。shift = 残す所（−1 左・上 〜 1 右・下） */
  function reframe(P, W, H, mode = 'fill', shift = 0) {
    const w0 = P.width, h0 = P.height;
    const s = mode === 'fill' ? Math.max(W / w0, H / h0) : Math.min(W / w0, H / h0);
    const ox = -shift * Math.max(0, w0 * s - W) / 2, oy = -shift * Math.max(0, h0 * s - H) / 2;
    const fitOf = (c, m, w, h2) => (c.fit === 'fill' ? Math.max(w / m.width, h2 / m.height) : c.fit === 'none' ? 1 : Math.min(w / m.width, h2 / m.height));
    for (const c of Object.values(P.clips)) {
      if (Proj.track(P, c.track).kind !== 'video') continue;
      if (c.text && !c.media) { textClip(c, w0, h0, W, H); continue; }
      let k;
      if (c.fill && !c.media) k = (mode === 'fill' || c.scale >= 1 ? Math.max : Math.min)(s * w0 / W, s * h0 / H);
      else {
        const m = P.media[c.media];
        if (!m || !m.width) continue;
        k = s * fitOf(c, m, w0, h0) / fitOf(c, m, W, H);
      }
      scaleClip(c, k, s, s, ox, oy);
    }
    subtitles(P, w0, h0, W, H);
    P.width = W; P.height = H;
    P.backdrop = mode === 'blur';
    return P;
  }

  return { MODES, load, get, reshapes, shapeName, reframe, get list() { return list; } };
})();
