// エフェクトの式（つまみ・乱数・大きさ）を exe と突き合わせる
//   python tools/effects_expect.py > tools/fixtures/effects_expect.json
//   node tools/test_effects.cjs
const fs = require('fs');
const path = require('path');
const assert = require('assert');
const Effects = require('../js/effects.js');
Effects.use(JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'assets', 'effects', 'effects.json'), 'utf8')));
const exp = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'effects_expect.json'), 'utf8').replace(/^﻿/, ''));
const { hash01, chainOf, compile, pyRound, kernelWeights } = Effects._internal;
let n = 0;
for (const [a, b, v] of exp.hash) { assert.ok(Math.abs(hash01(a, b) - v) < 1e-12, `hash ${a} ${b}`); n++; }
for (const [id, w, h, k, f, want] of exp.filters) {
  const e = Effects.get(id);
  assert.ok(e, id + ' がこちらに無い');
  const got = chainOf(e, Effects.values(e), w, h, k, f, f / 30);
  assert.strictEqual(got.length, want.length);
  got.forEach(([name, args], i) => {
    assert.strictEqual(name, want[i][0]);
    const text = Object.entries(args).map(([x, y]) => (/^\d+$/.test(x) ? y : x + '=' + y)).join(':');
    const nums = (s) => (s.match(/-?\d+\.?\d*(?:e[+-]?\d+)?/g) || []).map(Number);
    const a = nums(text), b = nums(want[i][1]);
    assert.strictEqual(a.length, b.length, `${id}: ${text} / ${want[i][1]}`);
    a.forEach((v, j) => assert.ok(Math.abs(v - b[j]) <= 1e-4 * Math.max(1, Math.abs(b[j])), `${id} n=${f}: ${text} / ${want[i][1]}`));
  });
  n++;
}
assert.deepStrictEqual([0.5, 1.5, 2.5, -0.5, -1.5, 2.4].map(pyRound).map((v) => v + 0), [0, 2, 2, 0, -2, 2]); n++;
assert.strictEqual(compile('1 if a > 2 else 5 // 2 + -7 % 3')({ a: 1 }), 4); n++;
assert.throws(() => compile('a.b')); n++;
for (const s of [0.5, 2, 5]) for (const st of [1, 2]) {        // ぼかしの重みの分散は σ²
  const w = kernelWeights(s, st);
  const v = 2 * w.reduce((x, y, i) => x + y * i * i, 0);
  assert.ok(Math.abs(Math.sqrt(v) / s - 1) < 0.06, `σ ${s} ${st}: ${Math.sqrt(v)}`); n++;
}
console.log(n, 'tests passed');
