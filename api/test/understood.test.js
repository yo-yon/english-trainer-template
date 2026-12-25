const test = require("node:test");
const assert = require("node:assert");
const S = require("../../src/srs.js");
const R = require("../src/roleplay.js");
const W = (...a) => ({ words: a.map((x) => (typeof x === "number" ? { w: "x", acc: x, err: "None" } : { w: "x", err: x })) });

test("understood：言い落としなし、崩れた単語は4語以上の文で1語まで", () => {
  assert.equal(S.understood(W(60, 70, 80)), true);
  assert.equal(S.understood(W(59, 90, 90, 90)), true);
  assert.equal(S.understood(W(59, 90, 90)), false, "3語の文では1語でも崩れたら不可");
  assert.equal(S.understood(W(59, 59, 90, 90, 90)), false);
  assert.equal(S.understood(W(95, 95, 95, 95, "Omission")), false);
  assert.equal(S.understood(W(95, 95, 59, "Insertion")), false, "余分な語は文の長さに数えない");
  assert.equal(S.understood(W("Mispronunciation", 90, 90, 90)), true);
  assert.equal(S.understood({ words: [] }), false);
  assert.equal(S.understood(null), false);
});

test("graduate：10回以上で通じたときだけ、もう一度 → 難しい", () => {
  assert.equal(S.graduate("again", true, 9), "again");
  assert.equal(S.graduate("again", true, 10), "hard");
  assert.equal(S.graduate("again", false, 30), "again");
  assert.equal(S.graduate("good", true, 30), "good");
});

test("practiceCount：回数がない以前のカードは答えた回数で代用し、nextState を通しても残る", () => {
  assert.equal(S.practiceCount(null), 0);
  assert.equal(S.practiceCount({ lapses: 6, reps: 2 }), 8);
  assert.equal(S.practiceCount({ lapses: 6, reps: 2, tries: 24 }), 24);
  assert.equal(S.nextState({ interval: 0, ease: 2, reps: 0, lapses: 5, tries: 12 }, "hard").tries, 12);
});

test("talkUnderstood：判定の付いた自分の発言だけを数える", () => {
  const h = [{ who: "ai", text: "Hi" }, { who: "me", text: "a", understood: true }, { who: "ai", text: "x" }, { who: "me", text: "b", understood: false }, { who: "me", text: "c" }];
  assert.deepEqual(S.talkUnderstood(h), { total: 2, ok: 1, missed: ["b"] });
  assert.deepEqual(S.talkUnderstood([]), { total: 0, ok: 0, missed: [] });
});

test("相手役：言い直しで返す指示と、通じたかの判定", () => {
  const scene = { id: "s", title: "t", role: "a clerk", setting: "shop", goal: "Buy a hat." };
  const h = [{ who: "ai", text: "Hi" }, { who: "me", text: "I go there yesterday" }];
  const p = R.prepare({ action: "turn", scene, history: h }).messages[0].content;
  assert.match(p, /you went there yesterday/);
  assert.match(p, /at most one error per reply/);
  assert.match(p, /do not pretend to understand/);
  assert.match(p, /set understood to false/);
  assert.match(p, /"understood": true/);
  assert.equal(R.cleanTurn({ reply: "OK", understood: false }, h).understood, false);
  assert.equal(R.cleanTurn({ reply: "OK", understood: true, help_ja: "ヒント" }, h).understood, true);
  assert.equal(R.cleanTurn({ reply: "OK", help_ja: "ヒント" }, h).understood, false, "返し忘れはヒントの有無で決める");
  assert.equal(R.cleanTurn({ reply: "OK" }, h).understood, true);
  assert.equal(R.cleanTurn({}, h).understood, null, "返事が空なら数えない");
});
