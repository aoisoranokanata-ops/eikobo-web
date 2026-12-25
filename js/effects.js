/* ------------------------------------------------------------
   エフェクト（クリップごと）。定義は exe と同じ assets/effects/effects.json（FFmpeg のフィルタの並び＋つまみ）。
   exe は FFmpeg のフィルタで、こちらは同じ計算を WebGL2 のシェーダで行う（FILTERS に 1 つずつ）。

   clip.fx = [{id, p: {つまみ: 値}, mix: 0〜1, area: [左, 上, 右, 下]（絵の割合）か null, on: false で休み}]。上から順に掛かる。
   - {…} の中は計算式。つまみの名前と w h（絵の大きさ）・k（1080p を 1 とした大きさ）・n（クリップ先頭からのコマ）・t（秒）、
     min max round int abs sin cos floor rand(番号)（コマごとの 0〜1）・hold(コマ数, 番号)。乱数の計算も exe と同じ
     （どこから再生しても、exe で開いても同じ動き。粒の並びだけは違う）。
   - 知らない id（exe の自作エフェクトなど）は消さずに持っておき、この端末では掛けない。
   - apply(source, w, h, fx, k, n, fps) は掛けた絵の canvas を返す（共有の 1 枚。すぐ drawImage すること）。
     source は見えている向き・切り抜き済みで w×h の canvas。
   ------------------------------------------------------------ */
const Effects = (() => {
  // ---- 計算式（Python の式の一部） ----------------------------------------------------
  function hash01(a, b) {
    let x = (Math.imul(Math.trunc(a) | 0, 73856093) ^ Math.imul(Math.trunc(b) | 0, 19349663) ^ 0x9E3779B9) >>> 0;
    x = Math.imul(x ^ (x >>> 16), 0x45D9F3B) >>> 0;
    x = Math.imul(x ^ (x >>> 16), 0x45D9F3B) >>> 0;
    return ((x ^ (x >>> 16)) >>> 0) / 4294967296;
  }
  /** Python の round（ちょうど半分は偶数へ） */
  function pyRound(v) {
    const f = Math.floor(v), d = v - f;
    if (d < 0.5) return f;
    if (d > 0.5) return f + 1;
    return f % 2 === 0 ? f : f + 1;
  }

  const parsed = new Map();
  /** 式 → 関数 (names) => 値 */
  function compile(expr) {
    if (parsed.has(expr)) return parsed.get(expr);
    const tok = expr.match(/\d+\.?\d*(?:e[+-]?\d+)?|\.\d+|[A-Za-z_]\w*|\/\/|<=|>=|[-+*/%()<>,]/g) || [];
    if (tok.join('') !== expr.replace(/\s+/g, '')) throw new Error('式の誤り: ' + expr);
    let i = 0;
    const eat = (v) => { if (tok[i] !== v) throw new Error('式の誤り: ' + expr); i++; };
    function cond() {
      const a = cmp();
      if (tok[i] !== 'if') return a;
      i++; const q = cmp(); eat('else'); const b = cond();
      return (s) => (q(s) ? a(s) : b(s));
    }
    function cmp() {
      const a = add(), o = tok[i];
      if (!['<', '>', '<=', '>='].includes(o)) return a;
      i++; const b = add();
      return o === '<' ? (s) => a(s) < b(s) : o === '>' ? (s) => a(s) > b(s) : o === '<=' ? (s) => a(s) <= b(s) : (s) => a(s) >= b(s);
    }
    function add() {
      let a = mul();
      while (tok[i] === '+' || tok[i] === '-') { const o = tok[i++], x = a, y = mul(); a = o === '+' ? (s) => x(s) + y(s) : (s) => x(s) - y(s); }
      return a;
    }
    function mul() {
      let a = unary();
      while (['*', '/', '%', '//'].includes(tok[i])) {
        const o = tok[i++], x = a, y = unary();
        a = o === '*' ? (s) => x(s) * y(s) : o === '/' ? (s) => x(s) / y(s) : o === '//' ? (s) => Math.floor(x(s) / y(s))
          : (s) => { const m = y(s), r = x(s) % m; return r && (r < 0) !== (m < 0) ? r + m : r; };
      }
      return a;
    }
    function unary() {
      if (tok[i] === '-') { i++; const a = unary(); return (s) => -a(s); }
      if (tok[i] === '+') { i++; return unary(); }
      return atom();
    }
    function atom() {
      const t = tok[i++];
      if (t === '(') { const a = cond(); eat(')'); return a; }
      if (/^[\d.]/.test(t || '')) { const v = Number(t); return () => v; }
      if (!/^[A-Za-z_]/.test(t || '')) throw new Error('式の誤り: ' + expr);
      if (tok[i] !== '(') return (s) => { if (!(t in s)) throw new Error('式にない名前: ' + t); return s[t]; };
      i++;
      const args = [];
      while (tok[i] !== ')') { args.push(cond()); if (tok[i] === ',') i++; else if (tok[i] !== ')') throw new Error('式の誤り: ' + expr); }
      i++;
      const F = {
        min: Math.min, max: Math.max, round: pyRound, int: Math.trunc, abs: Math.abs, sin: Math.sin, cos: Math.cos, floor: Math.floor,
      };
      if (t === 'rand') return (s) => hash01(s.n || 0, args[0] ? args[0](s) : 0);
      if (t === 'hold') return (s) => hash01(Math.floor((s.n || 0) / Math.max(1, Math.trunc(args[0](s)))), (args[1] ? args[1](s) : 0) + 1000);
      if (!F[t]) throw new Error('式に使えない関数: ' + t);
      return (s) => F[t](...args.map((a) => a(s)));
    }
    const fn = cond();
    if (i !== tok.length) throw new Error('式の誤り: ' + expr);
    parsed.set(expr, fn);
    return fn;
  }

  /** 計算した値を文字に（exe の _fmt = %.5g と同じ桁で丸める） */
  const fmt = (v) => { v = Number(v); return Number.isInteger(v) ? String(v) : String(Number(v.toPrecision(5))); };

  /** 式を埋めたフィルタの並び [[名前, {項目: 文字}], …] */
  function chainOf(e, values, w, h, k, n, t) {
    const names = { ...values, w, h, k, n, t };
    return e.chain.replace(/\{([^{}]*)\}/g, (_, x) => fmt(compile(x)(names))).split(',').map((s) => {
      const j = s.indexOf('=');
      const name = (j < 0 ? s : s.slice(0, j)).trim();
      const args = {};
      if (j >= 0) s.slice(j + 1).split(':').forEach((x, i) => { const q = x.indexOf('='); if (q < 0) args[i] = x; else args[x.slice(0, q)] = x.slice(q + 1); });
      return [name, args];
    });
  }

  // ---- 定義 -------------------------------------------------------------------------
  let defs = null, loading = null;
  function use(list) {
    defs = new Map();
    for (const d of list) {
      const e = { note: '', blend: 'normal', mix: 1, area: null, category: 'その他', ...d, params: (d.params || []).map((q) => ({ step: 1, ...q })) };
      if (chainOf(e, values(e), 640, 360, 1, 0, 0).every(([name]) => FILTERS[name])) defs.set(e.id, e);
      else console.warn('この端末では使えないエフェクト', d.id);
    }
    return defs;
  }
  const load = () => (loading = loading || fetch('./assets/effects/effects.json').then((r) => r.json()).then(use));
  const get = (id) => (defs && defs.get(id)) || null;
  const list = () => (defs ? [...defs.values()] : []);
  function values(e, p = {}) {
    const o = {};
    for (const q of e.params) o[q.key] = Math.min(q.max, Math.max(q.min, Number((p || {})[q.key] ?? q.default)));
    return o;
  }
  /** 新しく掛ける時の 1 つ */
  const make = (id) => { const e = get(id); return { id, p: values(e), mix: e.mix, area: e.area ? e.area.slice() : null }; };
  /** 掛けるものがあるか（休み・強さ 0・知らない物は数えない） */
  const active = (fx) => !!fx && fx.some((x) => x.on !== false && Number(x.mix ?? 1) > 0 && get(x.id));

  // ---- WebGL2 ------------------------------------------------------------------------
  let gl = null, cv = null, failed = false, vao = null, fbo = null;
  const progs = new Map();
  const free = new Map();          // 'w×h×形式' → 使い回すテクスチャ
  let halfFloat = false;

  const HEAD = `#version 300 es
precision highp float; precision highp int; precision highp sampler2D;
uniform sampler2D src; uniform sampler2D tex2; uniform ivec2 size; uniform vec4 a; uniform vec4 b; uniform ivec4 ia;
out vec4 o;
vec4 at(ivec2 q) { return texelFetch(src, clamp(q, ivec2(0), size - 1), 0); }
const vec3 LW = vec3(0.299, 0.587, 0.114);
vec3 toYuv(vec3 c) { float y = dot(c, LW); return vec3(y, (c.b - y) / 1.772, (c.r - y) / 1.402); }
vec3 toRgb(vec3 c) { return vec3(c.x + 1.402 * c.z, c.x - 0.344136 * c.y - 0.714136 * c.z, c.x + 1.772 * c.y); }
vec3 smp(vec2 q) { ivec2 i = ivec2(floor(q)); vec2 f = q - vec2(i);
  return mix(mix(at(i).rgb, at(i + ivec2(1, 0)).rgb, f.x), mix(at(i + ivec2(0, 1)).rgb, at(i + ivec2(1, 1)).rgb, f.x), f.y); }
`;
  const FS = {
    copy: 'void main() { ivec2 P = ivec2(gl_FragCoord.xy); o = texelFetch(src, P + ia.xy, 0); }',
    // 重み付きの一方向のぼかし（重みは tex2 の 1 行）。ia.xy = 向き、ia.z = 半径
    blur: `void main() { ivec2 P = ivec2(gl_FragCoord.xy); vec4 c = at(P); vec3 s = c.rgb * texelFetch(tex2, ivec2(0, 0), 0).r;
  for (int i = 1; i <= ia.z; i++) { float w = texelFetch(tex2, ivec2(i, 0), 0).r; s += w * (at(P + ia.xy * i).rgb + at(P - ia.xy * i).rgb); }
  o = vec4(s, c.a); }`,
    // 縮める（ia.xy = 1 画素にまとめる幅・高さ、平均。端の半端な分は有る所だけの平均）
    avg: `void main() { ivec2 P = ivec2(gl_FragCoord.xy) * ia.xy; vec4 s = vec4(0.0); float n = 0.0;
  for (int y = 0; y < ia.y; y++) for (int x = 0; x < ia.x; x++) { ivec2 q = P + ivec2(x, y); if (q.x < size.x && q.y < size.y) { s += texelFetch(src, q, 0); n += 1.0; } }
  o = s / max(n, 1.0); }`,
    // 縮めた絵 src をなめらかに広げる。不透明度は元（tex2）のもの
    expand: 'void main() { vec2 q = gl_FragCoord.xy / a.xy - 0.5; o = vec4(smp(q), texelFetch(tex2, ivec2(gl_FragCoord.xy), 0).a); }',
    blocks: 'void main() { ivec2 P = ivec2(gl_FragCoord.xy); o = vec4(at(P / ia.xy).rgb, texelFetch(tex2, P, 0).a); }',
    // a = R・G・B の幅、ia.x = 種、ia.y = 1 なら輝度・色差に
    noise: `uvec3 pcg(uvec3 v) { v = v * 1664525u + 1013904223u; v.x += v.y * v.z; v.y += v.z * v.x; v.z += v.x * v.y; v ^= v >> 16u; v.x += v.y * v.z; v.y += v.z * v.x; v.z += v.x * v.y; return v; }
void main() { ivec2 P = ivec2(gl_FragCoord.xy); vec4 c = at(P);
  uvec3 h = pcg(uvec3(P, ia.x)), g = pcg(h + 77u);
  vec3 u = max(vec3(h >> 8u) / 16777216.0, 1e-7), v = vec3(g >> 8u) / 16777216.0;
  vec3 n = sqrt(-2.0 * log(u)) * cos(6.2831853 * v) * a.rgb;
  if (ia.y == 1) n = vec3(1.164 * n.x + 1.596 * n.z, 1.164 * n.x - 0.392 * n.y - 0.813 * n.z, 1.164 * n.x + 2.017 * n.y);
  o = vec4(c.rgb + n, c.a); }`,
    satur: 'void main() { vec4 c = at(ivec2(gl_FragCoord.xy)); vec3 y = toYuv(c.rgb); y.yz *= a.x; o = vec4(toRgb(y), c.a); }',
    balance: `void main() { vec4 c = at(ivec2(gl_FragCoord.xy)); float l = max(c.r, max(c.g, c.b)) + min(c.r, min(c.g, c.b));
  float m = clamp((l - 0.333) * 4.0 + 0.5, 0.0, 1.0) * clamp((1.0 - l - 0.333) * 4.0 + 0.5, 0.0, 1.0) * 0.7;
  o = vec4(clamp(c.rgb + a.rgb * m, 0.0, 1.0), c.a); }`,
    // (v + b) * a
    linear: 'void main() { vec4 c = at(ivec2(gl_FragCoord.xy)); o = vec4((c.rgb + b.rgb) * a.rgb, c.a); }',
    vignette: `void main() { vec4 c = at(ivec2(gl_FragCoord.xy)); vec2 h = vec2(size) * 0.5; float d = length(floor(gl_FragCoord.xy) - h) / length(h);
  float f = d > 1.0 ? 0.0 : cos(a.x * d); f *= f; f *= f; o = vec4(c.rgb * f - (1.0 - f) * b.x, c.a); }`,
    chroma: `void main() { ivec2 P = ivec2(gl_FragCoord.xy); vec4 c = at(P);
  o = vec4(toRgb(vec3(toYuv(c.rgb).x, toYuv(at(P - ivec2(ia.x, 0)).rgb).y, toYuv(at(P - ivec2(ia.y, 0)).rgb).z)), c.a); }`,
    grid: 'void main() { ivec2 P = ivec2(gl_FragCoord.xy); vec4 c = at(P); bool on = P.y % ia.y < ia.z || P.x % ia.x < ia.z; o = vec4(on ? c.rgb * (1.0 - a.x) : c.rgb, c.a); }',
    // a = R の横・縦、G の横、B の横。b.x = 1 なら端は反対側から
    shift: `ivec2 wr(ivec2 q) { return b.x > 0.5 ? ivec2((q.x % size.x + size.x) % size.x, (q.y % size.y + size.y) % size.y) : q; }
void main() { ivec2 P = ivec2(gl_FragCoord.xy); o = vec4(at(wr(P - ia.xy)).r, at(wr(P - ivec2(ia.z, 0))).g, at(wr(P - ivec2(ia.w, 0))).b, at(P).a); }`,
    steps: 'void main() { vec4 c = at(ivec2(gl_FragCoord.xy)); o = vec4(floor(c.rgb * 255.0 / a.x + 0.5) * a.x / 255.0, c.a); }',
    // Canny: 5×5 のならし（ia.x = 1 なら白黒に）→ 傾きと細線化 → 2 段のしきい値
    canny1: `const float G[6] = float[6](15.0, 12.0, 5.0, 9.0, 4.0, 2.0);
void main() { ivec2 P = ivec2(gl_FragCoord.xy); vec3 s = vec3(0.0);
  for (int y = -2; y <= 2; y++) for (int x = -2; x <= 2; x++) { int p = max(abs(x), abs(y)), q = min(abs(x), abs(y));
    float w = p == 0 ? G[0] : p == 1 ? (q == 0 ? G[1] : G[3]) : (q == 0 ? G[2] : q == 1 ? G[4] : G[5]); s += w * at(P + ivec2(x, y)).rgb; }
  s /= 159.0; if (ia.x == 1) s = vec3(dot(s, LW)); o = vec4(s, at(P).a); }`,
    canny2: `void main() { ivec2 P = ivec2(gl_FragCoord.xy); vec3 v[25];
  for (int i = 0; i < 25; i++) v[i] = at(P + ivec2(i % 5 - 2, i / 5 - 2)).rgb;
  vec3 m[9]; vec3 gx = vec3(0.0), gy = vec3(0.0);
  for (int j = 0; j < 9; j++) { int c = (j / 3 + 1) * 5 + j % 3 + 1;
    vec3 x = v[c - 4] - v[c - 6] + 2.0 * (v[c + 1] - v[c - 1]) + v[c + 6] - v[c + 4];
    vec3 y = v[c + 4] - v[c - 6] + 2.0 * (v[c + 5] - v[c - 5]) + v[c + 6] - v[c - 4];
    m[j] = abs(x) + abs(y); if (j == 4) { gx = x; gy = y; } }
  vec3 r = vec3(0.0);
  if (P.x > 1 && P.y > 1 && P.x < size.x - 2 && P.y < size.y - 2) for (int c = 0; c < 3; c++) {
    float x = gx[c], y = gy[c]; int d = 1;                         // 1 = 縦の線どうし（上下）を比べる
    if (x != 0.0) { if (x < 0.0) { x = -x; y = -y; } float t = y / x; d = abs(t) <= 0.41421356 ? 3 : t > 0.41421356 && t < 2.41421356 ? 8 : t < -0.41421356 && t > -2.41421356 ? 6 : 1; }
    float A = d == 3 ? m[3][c] : d == 8 ? m[0][c] : d == 6 ? m[2][c] : m[1][c], B = d == 3 ? m[5][c] : d == 8 ? m[8][c] : d == 6 ? m[6][c] : m[7][c];
    r[c] = m[4][c] > A && m[4][c] > B ? m[4][c] : 0.0; }
  o = vec4(clamp(r, 0.0, 1.0), at(P).a); }`,
    canny3: `void main() { ivec2 P = ivec2(gl_FragCoord.xy); vec4 e = at(P); vec3 mx = vec3(0.0);
  for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) if (x != 0 || y != 0) mx = max(mx, at(P + ivec2(x, y)).rgb);
  vec3 r; for (int c = 0; c < 3; c++) r[c] = e[c] > a.y || (e[c] > a.x && mx[c] > a.y) ? e[c] : 0.0;
  if (ia.x == 1) r = 0.5 * (r + texelFetch(tex2, P, 0).rgb); o = vec4(r, e.a); }`,
    dilate: `void main() { ivec2 P = ivec2(gl_FragCoord.xy); vec4 e = at(P); vec3 m = e.rgb;
  for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) m = max(m, at(P + ivec2(x, y)).rgb); o = vec4(m, e.a); }`,
    // 縁を残すぼかし（一方向ずつ）。ia.xy = 向き、ia.z = 半径、a = 1/(2σs²), 1/(2σr²)
    bilat: `void main() { ivec2 P = ivec2(gl_FragCoord.xy); vec4 e = at(P); vec3 s = e.rgb; float w = 1.0, l = dot(e.rgb, LW);
  for (int i = -ia.z; i <= ia.z; i++) { if (i == 0) continue; vec3 c = at(P + ia.xy * i).rgb; float d = dot(c, LW) - l, g = exp(-float(i * i) * a.x - d * d * a.y); s += g * c; w += g; }
  o = vec4(s / w, e.a); }`,
    unsharp: `const float K[5] = float[5](1.0, 4.0, 6.0, 4.0, 1.0);
void main() { ivec2 P = ivec2(gl_FragCoord.xy); vec4 e = at(P); float s = 0.0;
  for (int y = 0; y < 5; y++) for (int x = 0; x < 5; x++) s += K[x] * K[y] * dot(at(P + ivec2(x - 2, y - 2)).rgb, LW);
  o = vec4(e.rgb + (dot(e.rgb, LW) - s / 256.0) * a.x, e.a); }`,
    lens: `void main() { vec2 c = floor(vec2(size) * 0.5), d = floor(gl_FragCoord.xy) - c; float r2 = dot(d, d) * 4.0 / dot(vec2(size), vec2(size));
  vec2 q = c + d * (1.0 + r2 * a.x + r2 * r2 * a.y); bool ok = q.x >= 0.0 && q.y >= 0.0 && q.x < float(size.x) && q.y < float(size.y);
  o = vec4(ok ? smp(q) : vec3(0.0), at(ivec2(gl_FragCoord.xy)).a); }`,
    tint: 'void main() { vec4 c = at(ivec2(gl_FragCoord.xy)); o = vec4(toRgb(vec3(dot(c.rgb, LW), a.xy)), c.a); }',
    invert: 'void main() { vec4 c = at(ivec2(gl_FragCoord.xy)); o = vec4(1.0 - c.rgb, c.a); }',
    // 元の絵 src の ia（左上・大きさ）に、掛けた絵 tex2 を重ねる。b.x = 重ね方、a.x = 強さ
    merge: `void main() { ivec2 P = ivec2(gl_FragCoord.xy); vec4 e = texelFetch(src, P, 0); ivec2 q = P - ia.xy;
  if (q.x < 0 || q.y < 0 || q.x >= ia.z || q.y >= ia.w) { o = e; return; }
  vec3 x = e.rgb, y = texelFetch(tex2, q, 0).rgb, r = y; int m = int(b.x + 0.5);
  if (m == 1) r = x * y; else if (m == 2) r = 1.0 - (1.0 - x) * (1.0 - y); else if (m == 3) r = min(x, y); else if (m == 4) r = max(x, y);
  else if (m == 5) r = mix(2.0 * x * y, 1.0 - 2.0 * (1.0 - x) * (1.0 - y), step(0.5, x));
  o = vec4(mix(x, r, a.x), e.a); }`,
    // 画面へ（WebGL は下が 0 なので上下を返す）
    show: 'void main() { ivec2 P = ivec2(gl_FragCoord.xy); o = texelFetch(src, ivec2(P.x, size.y - 1 - P.y), 0); }',
  };
  const BLENDS = ['normal', 'multiply', 'screen', 'darken', 'lighten', 'overlay'];

  function reset() { gl = null; cv = null; vao = null; fbo = null; progs.clear(); free.clear(); kernels.clear(); }

  function init() {
    if (gl && !gl.isContextLost()) return true;
    if (failed) return false;
    reset();
    cv = document.createElement('canvas');
    gl = cv.getContext('webgl2', { premultipliedAlpha: false, preserveDrawingBuffer: true, antialias: false, depth: false });
    if (!gl) { failed = true; console.warn('WebGL2 が使えないので、エフェクトは掛かりません'); return false; }
    halfFloat = !!gl.getExtension('EXT_color_buffer_float') || !!gl.getExtension('EXT_color_buffer_half_float');
    vao = gl.createVertexArray();
    gl.bindVertexArray(vao);
    fbo = gl.createFramebuffer();
    gl.disable(gl.BLEND);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    return true;
  }

  function program(name) {
    let q = progs.get(name);
    if (q) return q;
    const sh = (type, s) => {
      const x = gl.createShader(type);
      gl.shaderSource(x, s); gl.compileShader(x);
      if (!gl.getShaderParameter(x, gl.COMPILE_STATUS)) throw new Error(name + ': ' + gl.getShaderInfoLog(x));
      return x;
    };
    const pr = gl.createProgram();
    gl.attachShader(pr, sh(gl.VERTEX_SHADER, '#version 300 es\nvoid main() { gl_Position = vec4(gl_VertexID == 1 ? 3.0 : -1.0, gl_VertexID == 2 ? 3.0 : -1.0, 0.0, 1.0); }'));
    gl.attachShader(pr, sh(gl.FRAGMENT_SHADER, HEAD + FS[name]));
    gl.linkProgram(pr);
    if (!gl.getProgramParameter(pr, gl.LINK_STATUS)) throw new Error(name + ': ' + gl.getProgramInfoLog(pr));
    q = { pr };
    for (const u of ['src', 'tex2', 'size', 'a', 'b', 'ia']) q[u] = gl.getUniformLocation(pr, u);
    progs.set(name, q);
    return q;
  }

  /** 作業用の絵 {t, w, h}。hi = 途中の計算用に細かい値で */
  function texture(w, h, hi) {
    const half = !!hi && halfFloat, key = `${w}x${h}x${half}`;
    const pool = free.get(key);
    if (pool && pool.length) return pool.pop();
    const t = gl.createTexture();
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, t);
    for (const k of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D, k, gl.NEAREST);
    for (const k of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T]) gl.texParameteri(gl.TEXTURE_2D, k, gl.CLAMP_TO_EDGE);
    if (half) gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, w, h, 0, gl.RGBA, gl.HALF_FLOAT, null);
    else gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    return { t, w, h, key };
  }
  function release(x) {
    if (!free.has(x.key)) free.set(x.key, []);
    free.get(x.key).push(x);
  }
  /** 使わなくなった大きさの絵を捨てる（大きさが変わるたびに増えないように） */
  function trim() {
    let n = 0;
    for (const v of free.values()) n += v.length;
    for (const [k, v] of free) { while (n > 14 && v.length) { gl.deleteTexture(v.pop().t); n--; } if (!v.length) free.delete(k); }
  }

  /** シェーダを 1 回。out を渡さなければ画面（cv）へ */
  function draw(name, src, out, u = {}) {
    const q = program(name);
    gl.useProgram(q.pr);
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, src.t);
    gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, u.tex2 ? u.tex2.t || u.tex2 : null);
    gl.uniform1i(q.src, 0); gl.uniform1i(q.tex2, 1);
    gl.uniform2i(q.size, src.w, src.h);
    const v4 = (v = []) => [v[0] || 0, v[1] || 0, v[2] || 0, v[3] || 0];
    if (q.a) gl.uniform4fv(q.a, v4(u.a));
    if (q.b) gl.uniform4fv(q.b, v4(u.b));
    if (q.ia) gl.uniform4iv(q.ia, v4(u.ia));
    if (out) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, out.t, 0);
      gl.viewport(0, 0, out.w, out.h);
    } else {
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.viewport(0, 0, cv.width, cv.height);
    }
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    return out;
  }
  /** src を使い終わって、掛けた新しい絵を返す */
  function step(name, src, u, w = src.w, h = src.h, hi = false) {
    const out = draw(name, src, texture(w, h, hi), u);
    release(src);
    return out;
  }

  // ---- ぼかし（FFmpeg の gblur = 行って戻る指数の平均を steps 回。その重みをそのまま作る） ------------------
  const kernels = new Map();
  function kernelWeights(sigma, steps) {
    const lam = sigma * sigma / (2 * steps);
    const nu = (1 + 2 * lam - Math.sqrt(1 + 4 * lam)) / (2 * lam);
    const R = Math.min(60, Math.max(1, Math.ceil(Math.log(0.002) / Math.log(nu))));
    const one = new Float64Array(2 * R + 1);
    for (let i = -R; i <= R; i++) one[i + R] = nu ** Math.abs(i);
    let k = one, r = R;
    for (let s = 1; s < steps; s++) {
      const out = new Float64Array(k.length + one.length - 1);
      for (let i = 0; i < k.length; i++) for (let j = 0; j < one.length; j++) out[i + j] += k[i] * one[j];
      k = out; r += R;
    }
    const sum = k.reduce((x, y) => x + y, 0);
    let half = Array.from(k.slice(r), (v) => v / sum);
    while (half.length > 2 && half[half.length - 1] < 0.0004) half.pop();
    const s2 = half[0] + 2 * half.slice(1).reduce((x, y) => x + y, 0);
    half = half.map((v) => v / s2);
    return half;
  }
  function kernel(sigma, steps) {
    const key = `${sigma.toFixed(3)}/${steps}`;
    if (kernels.has(key)) return kernels.get(key);
    const w = kernelWeights(sigma, steps);
    const t = gl.createTexture();
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.R32F, w.length, 1, 0, gl.RED, gl.FLOAT, Float32Array.from(w));
    for (const k of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D, k, gl.NEAREST);
    const o = { t, r: w.length - 1, gl };
    kernels.set(key, o);
    return o;
  }
  function blur(src, sx, sy, steps) {
    // 大きいぼけは縮めてから（縮める・広げるぶんのぼけを引く）
    const f = Math.max(1, Math.floor(Math.min(sx, sy) / 5));
    const lo = f > 1 ? draw('avg', src, texture(Math.ceil(src.w / f), Math.ceil(src.h / f), true), { ia: [f, f] }) : null;
    let x = lo || src;
    const fix = (s) => Math.sqrt(Math.max(0.01, s * s - (f > 1 ? (f * f - 1) / 12 + f * f / 6 : 0))) / f;
    for (const [s, dir] of [[sx, [1, 0]], [sy, [0, 1]]]) {
      if (s < 0.15) continue;
      const kn = kernel(fix(s), steps);
      const out = draw('blur', x, texture(x.w, x.h, true), { ia: [...dir, kn.r], tex2: kn.t });
      if (x !== src) release(x);
      x = out;
    }
    if (f > 1) {
      const out = draw('expand', x, texture(src.w, src.h, true), { a: [f, f], tex2: src });
      release(x);
      x = out;
    }
    if (x !== src) release(src);
    return x;
  }

  // ---- フィルタ（FFmpeg の名前 → 同じ計算）。st.yuv = いま輝度・色差で扱っているか（粒の付き方が変わる） ------------------
  const num = (v, d = 0) => (v === undefined ? d : parseFloat(v));
  const alphaOf = (s) => { const m = /^black(?:@([\d.]+))?$/.exec(s || ''); return m ? num(m[1], 1) : 1; };
  /** round(val/A)*A の A */
  const stepOf = (s) => { const m = /^round\(val\/([\d.]+)\)\*([\d.]+)$/.exec(s || ''); if (!m) throw new Error('使えない lutrgb の式'); return Number(m[1]); };
  function hslChroma(h, s, l) {
    // FFmpeg の colorize と同じ: HSL → RGB → BT.709 の色差（それを BT.601 として戻すので、そのまま使う）
    const q = l < 0.5 ? l * (1 + s) : l + s - l * s, p = 2 * l - q;
    const c = (t) => { t = (t + 1) % 1; return t < 1 / 6 ? p + (q - p) * 6 * t : t < 0.5 ? q : t < 2 / 3 ? p + (q - p) * (2 / 3 - t) * 6 : p; };
    const r = c(h / 360 + 1 / 3), g = c(h / 360), b = c(h / 360 - 1 / 3);
    return [-0.11457 * r - 0.38543 * g + 0.5 * b, 0.5 * r - 0.45415 * g - 0.04585 * b];
  }
  const FILTERS = {
    null: (x) => x,
    format: (x, a, st) => { if (a[0] === 'rgb24') st.yuv = false; return x; },
    noise: (x, a, st) => {
      const s = (k) => num(a[k], num(a.alls, 0)) / Math.sqrt(3) / 255;
      st.grain = true;
      const seed = num(a.all_seed, num(a.c0_seed, 0));
      // rgb24 は 1 枚の板に R・G・B が並ぶので、c0 の粒が 3 色とも別々に付く
      const q = st.yuv ? [s('c0s'), s('c1s'), s('c2s')] : [s('c0s'), s('c0s'), s('c0s')];
      return q.some((v) => v > 0) ? step('noise', x, { a: q, ia: [seed, st.yuv ? 1 : 0] }) : x;
    },
    hue: (x, a, st) => { st.yuv = true; return step('satur', x, { a: [num(a.s, 1)] }); },
    colorbalance: (x, a, st) => { st.yuv = false; return step('balance', x, { a: [num(a.rm), num(a.gm), num(a.bm)] }); },
    exposure: (x, a, st) => { st.yuv = false; const m = 2 ** num(a.exposure); return step('linear', x, { a: [m, m, m] }); },
    // 粒の後では FFmpeg が輝度（16〜235）のまま掛けるので、黒の浮きの分だけ余計に沈む
    vignette: (x, a, st) => step('vignette', x, { a: [num(a.angle, Math.PI / 5)], b: [st.grain ? 16 / 219 : 0] }),
    chromashift: (x, a, st) => { st.yuv = true; return step('chroma', x, { ia: [num(a.cbh), num(a.crh)] }); },
    gblur: (x, a) => blur(x, num(a.sigma, 0.5), num(a.sigmaV, num(a.sigma, 0.5)), num(a.steps, 1)),
    drawgrid: (x, a) => step('grid', x, { ia: [num(a.w) || x.w, num(a.h) || x.h, num(a.t, 1)], a: [alphaOf(a.c)] }),
    rgbashift: (x, a, st) => { st.yuv = false; return step('shift', x, { ia: [num(a.rh), num(a.rv), num(a.gh), num(a.bh)], b: [a.edge === 'wrap' ? 1 : 0] }); },
    pixelize: (x, a) => {
      // 横 → 縦の順に平均（区切りの大きさに関係なく、1 画素を 1 回ずつ読むだけで済む）
      const w = num(a.w, 16), h = num(a.h, 16);
      const m = draw('avg', x, texture(Math.ceil(x.w / w), x.h, true), { ia: [w, 1] });
      const s = step('avg', m, { ia: [1, h] }, m.w, Math.ceil(x.h / h), true);
      const out = draw('blocks', s, texture(x.w, x.h), { ia: [w, h], tex2: x });
      release(s); release(x);
      return out;
    },
    lutrgb: (x, a, st) => { st.yuv = false; return step('steps', x, { a: [stepOf(a.r)] }); },
    edgedetect: (x, a, st) => {
      const mixed = a.mode === 'colormix';
      st.yuv = false;
      const e = step('canny2', draw('canny1', x, texture(x.w, x.h, true), { ia: [mixed ? 0 : 1] }), {}, x.w, x.h, true);
      const out = step('canny3', e, { a: [num(a.low, 20 / 255), num(a.high, 50 / 255)], ia: [mixed ? 1 : 0], tex2: x });
      release(x);
      return out;
    },
    dilation: (x, a) => (num(a.threshold0, 65535) > 0 ? step('dilate', x) : x),
    negate: (x) => step('invert', x),
    bilateral: (x, a) => {
      const ss = num(a.sigmaS, 0.1), sr = num(a.sigmaR, 0.1), r = Math.min(24, Math.max(1, Math.ceil(ss * 2)));
      const q = [1 / (2 * ss * ss), 1 / (2 * sr * sr)];
      return step('bilat', step('bilat', x, { a: q, ia: [1, 0, r] }, x.w, x.h, true), { a: q, ia: [0, 1, r] });
    },
    unsharp: (x, a, st) => { st.yuv = true; return step('unsharp', x, { a: [num(a.la, 1)] }); },
    colorlevels: (x, a) => {
      const lo = [num(a.rimin), num(a.gimin), num(a.bimin)];
      return step('linear', x, { a: lo.map((v) => 1 / (1 - v)), b: lo.map((v) => -v) });
    },
    lenscorrection: (x, a) => step('lens', x, { a: [num(a.k1), num(a.k2)] }),
    colorize: (x, a, st) => { st.yuv = true; return step('tint', x, { a: hslChroma(num(a.hue), num(a.saturation, 0.5), num(a.lightness, 0.5)) }); },
  };

  const errors = new Map();
  function apply(source, w, h, fx, k, n, fps) {
    if (!active(fx) || w < 8 || h < 8 || !init()) return null;
    let cur = texture(w, h);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, cur.t);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, gl.RGBA, gl.UNSIGNED_BYTE, source);
    for (const it of fx) {
      const e = get(it.id), mix = Math.min(1, Math.max(0, Number(it.mix ?? 1)));
      if (!e || it.on === false || mix <= 0) continue;
      let [x0, y0, x1, y1] = [0, 0, w, h];
      if (it.area) { const [l, t, r, b] = it.area; [x0, y0, x1, y1] = [Math.trunc(l * w), Math.trunc(t * h), Math.min(w, Math.ceil(r * w)), Math.min(h, Math.ceil(b * h))]; }
      const pw = x1 - x0, ph = y1 - y0;
      if (pw < 8 || ph < 8) continue;
      try {
        let x = draw('copy', cur, texture(pw, ph), { ia: [x0, y0] });
        const st = { yuv: false };
        for (const [name, args] of chainOf(e, values(e, it.p), pw, ph, k, n, n / fps)) x = FILTERS[name](x, args, st);
        cur = step('merge', cur, { tex2: x, ia: [x0, y0, pw, ph], a: [mix], b: [BLENDS.indexOf(e.blend)] });
        release(x);
      } catch (err) {
        if (!errors.has(e.id)) console.warn('エフェクトを掛けられません', e.id, err);
        errors.set(e.id, String((err && err.message) || err));
      }
    }
    if (cv.width !== w || cv.height !== h) { cv.width = w; cv.height = h; }
    draw('show', cur, null);
    release(cur);
    trim();
    return cv;
  }

  return { load, use, get, list, values, make, active, apply, errors, get ready() { return !!defs; }, _internal: { compile, hash01, pyRound, chainOf, fmt, kernelWeights, FILTERS } };
})();

if (typeof module !== 'undefined') module.exports = Effects;
