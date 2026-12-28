const test = require("node:test");
const assert = require("node:assert");
const S = require("../../src/srs.js");
const M = require("../../src/mouth.js");

test("口の形：番号は 0〜21 の22種類、発音の説明にある音はすべて絵がある", () => {
  assert.equal(M.VISEMES.length, 22);
  for (const v of M.VISEMES) for (const k of v) assert.ok(M.SHAPES[k], k);
  for (const k of Object.keys(S.PHONEME_GUIDE)) assert.ok(M.phonemeShapes(k), k);
  assert.equal(M.phonemeShapes(S.normPh("ɹ"))[0], M.SHAPES.r);
  assert.deepEqual(M.phonemeShapes(S.normPh("ɛɹ")), [M.SHAPES.eh, M.SHAPES.r]);
  assert.equal(M.phonemeShapes("zzz"), null);
  assert.notDeepEqual(M.phonemeShapes("θ"), M.phonemeShapes("t"), "番号が同じ音も、止まった絵では分ける");
});
test("cleanEvents：100ナノ秒 → ミリ秒、時刻順、範囲外は捨てる", () => {
  assert.deepEqual(M.cleanEvents([{ audioOffset: 5000000, visemeId: 14 }, { audioOffset: 500000, visemeId: 0 }, { audioOffset: 1, visemeId: 99 }, { audioOffset: NaN, visemeId: 1 }]), [[50, 0], [500, 14]]);
  assert.deepEqual(M.cleanEvents(undefined), []);
});
test("shapeAt：前の形からなめらかに移り、二重母音は途中で動く", () => {
  const ev = [[0, 0], [100, 14], [300, 11], [700, 0]];
  assert.deepEqual(M.shapeAt([], 10), M.SHAPES.rest);
  assert.deepEqual(M.shapeAt(ev, 250), M.SHAPES.l);
  const mid = M.shapeAt(ev, 130);
  assert.ok(mid.open > 0 && mid.open < M.SHAPES.l.open);
  const a = M.shapeAt(ev, 392), b = M.shapeAt(ev, 690);
  assert.ok(a.open > 0.9 && b.open < 0.25, "ai：大きく開けた形から i の形へ");
  assert.ok(M.shapeAt(ev, 5000).open < 0.01);
});
test("絵に数値でない値が混ざらない", () => {
  for (const k in M.SHAPES) for (const s of [M.frontSVG(M.SHAPES[k]), M.sideSVG(M.SHAPES[k])]) assert.ok(!/NaN|undefined|Infinity/.test(s), k);
});
test("音ごとの動き：説明のある音はすべて動き、決め手の段階は止まった絵と同じ形", () => {
  for (const k of [...Object.keys(S.PHONEME_GUIDE), "ɛr"]) {
    const m = M.phonemeMotion(k);
    assert.ok(m && m.steps.length >= 2 && m.steps[m.key], k);
    for (const x of m.steps) { assert.ok(x.cap && x.ms > 0, k); assert.ok(!/NaN|undefined/.test(M.sideSVG(x.p, x)), k); }
    if (!["tʃ", "dʒ"].includes(k)) assert.equal(m.steps[m.key].p, M.phonemeShapes(k)[0], k);
    let prev = M.motionAt(m, 0).p; // とびがなく、なめらかに動く
    for (let t = 0; t <= M.motionLength(m) + 100; t += 16) { const x = M.motionAt(m, t); assert.ok(Math.abs(x.p.by - prev.by) < 5 && Math.abs(x.p.ty - prev.ty) < 5, k + t); prev = x.p; }
    assert.equal(M.motionAt(m, 1e6).i, m.steps.length - 1);
  }
  assert.equal(M.phonemeMotion("zzz"), null);
  const k = M.phonemeMotion("k");
  assert.ok(k.steps[1].touch && !k.steps[0].touch && k.steps[2].air === "mouth");
  assert.equal(M.phonemeMotion("ŋ").steps[1].air, "nose");
  for (const r of ["r", "s", "ʃ"]) assert.ok(M.phonemeMotion(r).steps.every((x) => !x.touch), "付けない音に、付ける印を出さない");
});
