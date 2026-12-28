const test = require("node:test");
const assert = require("node:assert");
const S = require("../../src/srs.js");
const T = "2026-12-26";
const sc = [
  { id: "old1", title: "カフェで注文", goal_ja: "注文して支払う", group: "旅行・日常" },
  { id: "old2", title: "登壇者に質問", group: "カンファレンス", targets: ["so far"] },
  { id: "wk", title: "タクシー", added: "2026-12-22", group: "旅行・日常" },
  { id: "new", title: "会議で確認", added: T, group: "職場" },
];
test("おすすめ：今日届いた場面 → 最近7日 → まだ話していないもの → いちばん前に話したもの", () => {
  const id = (p, d = T) => S.recommendScene(sc, p, d).id;
  assert.equal(id({}), "new");
  assert.equal(id(undefined), "new");
  assert.equal(id({ new: T }), "wk");
  const third = id({ new: T, wk: T });
  assert.ok(["old1", "old2"].includes(third));
  assert.equal(id({ new: T, wk: T }), third, "同じ日は同じ場面");
  assert.equal(id({ new: T, wk: T, old1: "2026-12-01", old2: "2026-11-30" }), "old2");
  assert.equal(S.recommendScene([], {}, T), null);
});
test("話した場面の記録は新しい順に上限まで。今の場面は必ず残る", () => {
  let p = {};
  for (let i = 0; i < 5; i++) p = S.markPlayed(p, "s" + i, T, 3);
  assert.equal(Object.keys(p).length, 3);
  assert.ok(p.s4);
  assert.equal(S.markPlayed({ a: "2026-12-01" }, "a", T).a, T);
});
test("場面の検索：題名・目的・分野・表現", () => {
  const ids = (o) => S.findScenes(sc, o).map((x) => x.id);
  assert.deepEqual(ids({ q: "かふぇ" }), ["old1"]);
  assert.deepEqual(ids({ q: "SO FAR" }), ["old2"]);
  assert.deepEqual(ids({ q: "旅行 支払" }), ["old1"]);
  assert.deepEqual(ids({ group: "旅行・日常" }), ["old1", "wk"]);
  assert.equal(ids({}).length, 4);
});
