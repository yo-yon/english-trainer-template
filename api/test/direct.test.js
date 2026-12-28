const test = require("node:test");
const assert = require("node:assert");
const S = require("../../src/srs.js");
const table = require("../../src/seed/direct.json");
// 表の単語は、はじめの教材と、共通の教材パックで届く単語（届いた単語から順に直結で出る）
const mine = Object.keys(table).map((word) => ({ id: word, word, meaning: "意味：" + word, category: "general" }));
const words = [...mine, { id: "zz", word: "zzz", meaning: "表にない単語", category: "general" }];

test("直結の表：重複・単語自身の混入がない", () => {
  const keys = Object.keys(table);
  const vals = keys.map((k) => table[k].emoji || table[k].en);
  assert.equal(new Set(vals).size, keys.length);
  for (const k of keys) {
    const x = table[k];
    assert.ok(!!x.emoji !== !!x.en, k);
    if (x.en) { assert.ok(x.en.length <= 60, k); for (const p of k.split(" ").filter((t) => t.length > 3)) assert.ok(!x.en.toLowerCase().includes(p), k); }
  }
});

test("直結の4択：全単語で、同じ種類の4つが作れ、意味の近い組は並ばない", () => {
  const byId = new Map(words.map((w) => [w.id, table[w.word.toLowerCase()]]));
  for (const w of mine) for (let i = 0; i < 20; i++) {
    const c = S.directChoices(w, words, table);
    assert.equal(c.length, 4, w.word);
    assert.equal(new Set(c.map((x) => x.meaning)).size, 4);
    assert.ok(c.some((x) => x.id === w.id));
    const me = byId.get(w.id);
    for (const x of c.filter((y) => y.id !== w.id)) {
      const d = byId.get(x.id);
      assert.equal(!!d.emoji, !!me.emoji);
      assert.ok(!(d.near || []).some((g) => (me.near || []).includes(g)), `${w.word}`);
    }
  }
  assert.equal(S.directChoices({ id: "z", word: "zzz" }, words, table), null);
  assert.equal(S.directChoices(mine[0], [mine[0]], table), null);
});

test("直結を出すのは表にある単語の reps 3 以上の奇数回。7・15 は例文のまま", () => {
  const w = mine[0];
  assert.deepEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 11, 15].filter((reps) => S.isDirectTurn({ reps }, w, table)), [3, 5, 9, 11]);
  assert.equal(S.isDirectTurn(undefined, w, table), false);
  assert.equal(S.isDirectTurn({ reps: 3 }, { word: "zzz" }, table), false);
  assert.equal(S.isDirectTurn({ reps: 3 }, w, {}), false);
});

test("直結の記録：正解だけ時間を足し、15秒を超えた回は時間に入れない", () => {
  let l = S.directLogAdd(undefined, "direct", true, 2000);
  l = S.directLogAdd(l, "direct", true, 3000);
  l = S.directLogAdd(l, "direct", true, 60000);
  l = S.directLogAdd(l, "direct", false, 1000);
  l = S.directLogAdd(l, "ja", true, 0);
  assert.deepEqual(l.direct, { n: 4, ok: 3, timed: 2, ms: 5000 });
  assert.equal(S.directAvg(l.direct), 2.5);
  assert.equal(S.directAvg(l.ja), null);
});
