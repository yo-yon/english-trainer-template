const test = require("node:test");
const assert = require("node:assert");
const S = require("../../src/srs.js");
const words = [
  { id: "a", word: "set up", meaning: "準備する、設定する", synonyms: ["arrange"], category: "general", order: 2 },
  { id: "b", word: "connector", meaning: "コネクタ（外部サービスとつなぐ部品）", synonyms: [], category: "tech", order: 1 },
  { id: "c", word: "up", meaning: "上へ", category: "general", order: 3 },
  { id: "d", word: "upgrade", meaning: "更新する", category: "tech", order: 4 },
];
const cards = { a: { reps: 2, lapses: 0, interval: 3, due: 500 }, b: { reps: 0, lapses: 2, interval: 0, due: 100 }, d: { reps: 6, lapses: 1, interval: 30, due: 900 } };
const ids = (o) => S.listItems("word", words, cards, o).rows.map((r) => r.item.id);

test("一覧：復習が近い順、未学習は最後", () => assert.deepEqual(ids({}), ["b", "a", "d", "c"]));
test("検索：完全一致 → 前方一致 → 含む。日本語・ひらがな・全角・類義語でも見つかる", () => {
  assert.deepEqual(ids({ q: "up" }), ["c", "d", "a"]);
  assert.deepEqual(ids({ q: "設定" }), ["a"]);
  assert.deepEqual(ids({ q: "こねくた" }), ["b"]);
  assert.deepEqual(ids({ q: "ＵＰＧ" }), ["d"]);
  assert.deepEqual(ids({ q: "arrange" }), ["a"]);
  assert.deepEqual(ids({ q: "up 設定" }), ["a"]);
  assert.deepEqual(ids({ q: "(.*" }), []);
  assert.equal(ids({ q: "  " }).length, 4);
});
test("覚え具合と種類でしぼる。件数は覚え具合でしぼる前の数", () => {
  assert.deepEqual(ids({ status: "weak" }), ["b"]);
  assert.deepEqual(ids({ category: "tech" }), ["b", "d"]);
  assert.deepEqual(S.listItems("word", words, cards, { status: "weak" }).counts, { all: 4, weak: 1, learn: 1, done: 1, new: 1 });
});
test("itemStatus：苦手は、忘れた直後か3回以上忘れたもの。文は点数で決める", () => {
  assert.equal(S.itemStatus("word", { reps: 1, lapses: 2, interval: 1 }), "learn");
  assert.equal(S.itemStatus("word", { reps: 1, lapses: 3, interval: 1 }), "weak");
  assert.equal(S.itemStatus("word", { reps: 5, lapses: 3, interval: 21 }), "done");
  assert.deepEqual([79, 80, 90].map((best) => S.itemStatus("sentence", { best })), ["weak", "learn", "done"]);
  assert.equal(S.itemStatus("sentence", undefined), "new");
});
