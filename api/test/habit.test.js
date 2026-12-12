const test = require("node:test");
const assert = require("node:assert");
const S = require("../../src/srs.js");

const day = (c = 1) => ({ w: 5, s: 5, t: 1, c });

test("addDays・weekOf は月をまたいでも正しい", () => {
  assert.equal(S.addDays("2026-10-31", 1), "2026-11-01");
  assert.equal(S.addDays("2026-03-01", -1), "2026-02-28");
  assert.equal(S.weekOf("2026-11-16"), "2026-11-16"); // 月曜
  assert.equal(S.weekOf("2026-11-15"), "2026-11-09"); // 日曜は前の週
});

test("habitRings：残り0は満タン、会話は回数", () => {
  const r = S.habitRings({ w: 6, s: 2, t: 0 }, { w: 4, s: 0 }, 1);
  assert.equal(r.w.p, 0.6);
  assert.equal(r.w.total, 10);
  assert.equal(r.s.p, 1);
  assert.equal(r.t.p, 0);
  const z = S.habitRings({}, { w: 0, s: 0 }, 1);
  assert.equal(z.w.p, 1);
});

test("habitCounts：5分だけモードは、取り組んだリングのどれか1つが満タンなら数える（v0.31.0）", () => {
  // シャドーイングだけ満タン
  const sh = S.habitRings({ w: 2, s: 5, t: 0 }, { w: 8, s: 0 });
  assert.equal(S.habitCounts({ w: 2, s: 5, t: 0, f: 1 }, sh), true);
  assert.equal(S.habitCounts({ w: 2, s: 5, t: 0 }, sh), false);
  // 会話だけ1回
  const tk = S.habitRings({ w: 0, s: 0, t: 1 }, { w: 10, s: 5 });
  assert.equal(S.habitCounts({ t: 1, f: 1 }, tk), true);
  // 今日の文が0件（最初から満タン）でも、取り組んでいなければ数えない
  const empty = S.habitRings({ w: 1, s: 0, t: 0 }, { w: 9, s: 0 });
  assert.equal(empty.s.p, 1);
  assert.equal(S.habitCounts({ w: 1, f: 1 }, empty), false);
  assert.equal(S.habitFiveP({ w: 1 }, empty), 0.1);
});

test("habitFiveNext：途中のもの（いちばん進んだもの）、なければ単語から", () => {
  const r = S.habitRings({ w: 2, s: 3, t: 0 }, { w: 8, s: 2 });
  assert.equal(S.habitFiveNext({ w: 2, s: 3 }, r), "s");
  const z = S.habitRings({}, { w: 10, s: 5 });
  assert.equal(S.habitFiveNext({}, z), "w");
  const noWords = S.habitRings({}, { w: 0, s: 5 });
  assert.equal(S.habitFiveNext({}, noWords), "s");
});

test("habitCounts：3つ満タン、または5分だけモードで単語が満タン。何もしていない日は数えない", () => {
  const full = S.habitRings({ w: 3, s: 2, t: 1 }, { w: 0, s: 0 });
  assert.equal(S.habitCounts({ w: 3, s: 2, t: 1 }, full), true);
  const part = S.habitRings({ w: 3, s: 1, t: 0 }, { w: 0, s: 2 });
  assert.equal(S.habitCounts({ w: 3, s: 1, t: 0 }, part), false);
  assert.equal(S.habitCounts({ w: 3, s: 1, t: 0, f: 1 }, part), true);
  const none = S.habitRings({}, { w: 0, s: 0 });
  assert.equal(S.habitCounts({ f: 1 }, none), false);
});

test("habitScan：続けた日を数え、今日は終えたら +1", () => {
  const h = { days: { "2026-11-13": day(), "2026-11-14": day(), "2026-11-15": day() } };
  let s = S.habitScan(h, "2026-11-16");
  assert.equal(s.run, 3);
  assert.equal(s.current, 3);
  assert.equal(s.todayDone, false);
  h.days["2026-11-16"] = day();
  s = S.habitScan(h, "2026-11-16");
  assert.equal(s.current, 4);
  assert.equal(s.best, 4);
});

test("habitScan：休んだ日はその週のお休み券で切れない。同じ週に2回休むと切れる", () => {
  // 11/10(火)〜11/15(日) は同じ週。11/12 を休む → お休み券
  const h = { days: { "2026-11-10": day(), "2026-11-11": day(), "2026-11-13": day(), "2026-11-14": day(), "2026-11-15": day() } };
  let s = S.habitScan(h, "2026-11-16");
  assert.equal(s.states["2026-11-12"], "rest");
  assert.equal(s.run, 5); // 休んだ日は増えない
  assert.equal(s.freezeLeft, 1); // 11/16 からは新しい週
  delete h.days["2026-11-14"];
  s = S.habitScan(h, "2026-11-16");
  assert.equal(s.states["2026-11-14"], "miss");
  assert.equal(s.run, 1);
  assert.equal(s.best, 3);
});

test("habitScan：今週のお休み券を使ったら残り0", () => {
  const h = { days: { "2026-11-16": day(), "2026-11-18": day() } };
  const s = S.habitScan(h, "2026-11-19");
  assert.equal(s.states["2026-11-17"], "rest");
  assert.equal(s.freezeLeft, 0);
  assert.equal(s.run, 2);
});

test("habitScan：連続が0のときはお休み券を使わない", () => {
  const h = { days: { "2026-11-10": { w: 1 } } }; // 数えなかった日だけ
  const s = S.habitScan(h, "2026-11-12");
  assert.equal(s.states["2026-11-10"], "miss");
  assert.equal(s.states["2026-11-11"], "miss");
  assert.equal(s.freezeLeft, 1);
});

test("habitWeek：直近7日の点", () => {
  const h = { days: { "2026-11-14": day(), "2026-11-15": day() } };
  const w = S.habitWeek(h, "2026-11-16");
  assert.equal(w.length, 7);
  assert.deepEqual(w.map((x) => x.state), ["none", "none", "none", "none", "done", "done", "today"]);
  assert.equal(w[6].dow, "月");
});

test("habitFold：古い日をまとめても連続日数と最長は変わらない", () => {
  const days = {};
  for (let d = "2026-08-01"; d <= "2026-11-15"; d = S.addDays(d, 1)) if (d !== "2026-09-02") days[d] = day();
  const h = { days: JSON.parse(JSON.stringify(days)) };
  const before = S.habitScan({ days }, "2026-11-16");
  S.habitFold(h, "2026-11-16");
  assert.ok(Object.keys(h.days).length <= S.HABIT_KEEP);
  assert.ok(h.anchor);
  const after = S.habitScan(h, "2026-11-16");
  assert.equal(after.run, before.run);
  assert.equal(after.best, before.best);
  // 2回まとめても同じ
  S.habitFold(h, "2026-11-20");
  h.days["2026-11-16"] = day(); h.days["2026-11-17"] = day(); h.days["2026-11-18"] = day(); h.days["2026-11-19"] = day();
  assert.equal(S.habitScan(h, "2026-11-20").run, before.run + 4);
});

test("ながら聞き：週ごとに分数と割合を足し、確認は別に残す", () => {
  let l = S.listenAdd(null, { min: 15, rate: 50, title: "  6 Minute   English " }, "2026-12-12");
  l = S.listenAdd(l, { min: 20, rate: 99 }, "2026-12-13"); // 決まった割合以外は付けない
  l = S.listenAdd(l, { min: 10, rate: 80, test: true, title: "Boost #100" }, "2026-12-14"); // 月曜＝次の週
  assert.deepEqual(l.weeks["2026-12-07"], { min: 35, n: 2, rs: 50, rn: 1 });
  assert.deepEqual(l.weeks["2026-12-14"], { min: 10, n: 1, rs: 80, rn: 1 });
  assert.equal(l.last.title, "Boost #100");
  assert.deepEqual(l.tests, [{ d: "2026-12-14", rate: 80, title: "Boost #100" }]);
  const ws = S.listenWeeks(l, 3, "2026-12-14");
  assert.deepEqual(ws.map((w) => [w.week, w.min, w.avg]), [["2026-11-30", 0, null], ["2026-12-07", 35, 50], ["2026-12-14", 10, 80]]);
  assert.equal(S.listenTestedThisMonth(l, "2026-12-20"), true);
  assert.equal(S.listenTestedThisMonth(l, "2027-01-02"), false);
});

test("ながら聞き：分数は1〜180分、割合なしの確認は残さない、古い週は消す", () => {
  let l = S.listenAdd({}, { min: 999, test: true }, "2026-12-12");
  assert.equal(l.last.min, 180);
  assert.equal(l.tests, undefined);
  assert.equal(S.listenAdd({}, { min: 0 }, "2026-12-12").last.min, 1);
  for (let i = 0; i < 20; i++) l = S.listenAdd(l, { min: 5 }, S.addDays("2026-01-05", i * 7));
  assert.equal(Object.keys(l.weeks).length, S.LISTEN_WEEKS);
});

test("記録のカレンダー：聞いた日に印", () => {
  const cells = S.habitMonth({ days: { "2026-12-03": { l: 15 } } }, "2026-12", "2026-12-12");
  assert.equal(cells.find((c) => c.date === "2026-12-03").listen, true);
  assert.equal(cells.find((c) => c.date === "2026-12-04").listen, false);
});
