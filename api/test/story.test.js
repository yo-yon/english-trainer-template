const test = require("node:test");
const assert = require("node:assert");
const T = require("../src/story.js");

const script = [{ en: "Hi, I'm Ken from Japan.", ja: "日本から来たKenです。" }, { en: "I build business apps with Power Platform.", ja: "Power Platformで業務アプリを作っています。" }];

test("話題：6つ、ID と問いかけがそろっている", () => {
  assert.equal(T.TOPICS.length, 6);
  for (const t of T.TOPICS) { assert.match(t.id, /^[a-z]+$/); assert.match(t.cue, /\?$/); assert.ok(t.title && t.hint); }
  assert.equal(new Set(T.TOPICS.map((t) => t.id)).size, 6);
  assert.equal(T.topicOf("nope"), null);
});

test("入力の検査：話題・action・メモ・台本の有無・話した内容", () => {
  assert.equal(T.prepare(null).error, "body");
  assert.equal(T.prepare({ topic: "x", action: "memo" }).error, "topic");
  assert.equal(T.prepare({ topic: "intro", action: "x" }).error, "action");
  assert.equal(T.prepare({ topic: "intro", action: "script", memo: "短い" }).error, "memo");
  assert.equal(T.prepare({ topic: "intro", action: "check", spoken: "hello there my name is" }, {}).error, "no_script");
  assert.equal(T.prepare({ topic: "intro", action: "check", spoken: "hello" }, { script }).error, "spoken");
  assert.equal(T.prepare({ topic: "intro", action: "memo", memo: "" }).memo, "", "メモは空でも保存できる");
});

test("台本：メモの事実だけを使う指示と、問いかけを AI に渡す", () => {
  const p = T.prepare({ topic: "job", action: "script", memo: "  Power Platform のアーキテクト。\n\n\n\n会計事務所向けに自動化。 " });
  assert.ifError(p.error);
  assert.equal(p.memo, "Power Platform のアーキテクト。\n\n会計事務所向けに自動化。");
  assert.match(p.messages[0].content, /Use ONLY the facts/);
  assert.match(p.messages[0].content, /So, what do you do\?/);
  assert.match(p.messages[1].content, /会計事務所向けに自動化/);
  assert.ok(T.prepare({ topic: "job", action: "script", memo: "あ".repeat(2000) }).memo.length <= T.MAX_MEMO);
});

test("台本の整形：日本語・長すぎる文は外し、文末に記号を付け、手がかりは台本の中の語句だけ", () => {
  const r = T.cleanScript({
    sentences: [
      { en: "Hi, I'm Ken from Japan", ja: "日本から来たKenです。" },
      { en: "日本語の文です" },
      { en: Array(31).fill("word").join(" ") },
      { en: "I build business apps with Power Platform.", ja: "not japanese" },
    ],
    keys: ["from Japan", "business apps", "something else", "日本"],
  });
  assert.equal(r.sentences.length, 2);
  assert.equal(r.sentences[0].en, "Hi, I'm Ken from Japan.");
  assert.equal(r.sentences[1].ja, "", "訳が日本語でなければ空");
  assert.deepEqual(r.keys, ["from Japan", "business apps"]);
  assert.equal(T.cleanScript({ sentences: [{ en: "Only one sentence." }] }), null, "2文に満たなければ作り直し");
  assert.equal(T.cleanScript(null), null);
});

test("話した内容の確認：台本と話した英文と長さを AI に渡す", () => {
  const p = T.prepare({ topic: "intro", action: "check", spoken: "I am Ken and I make apps with power platform", seconds: 21.6 }, { script });
  assert.ifError(p.error);
  assert.equal(p.seconds, 22);
  assert.match(p.messages[1].content, /I build business apps with Power Platform\./);
  assert.match(p.messages[1].content, /about 22 seconds/);
  assert.match(p.messages[0].content, /Could you tell me a little about yourself\?/);
});

test("指摘の整形：決まった判定だけ、件数の上限、日本語の言い直しは捨てる", () => {
  const r = T.cleanCheck({ grade: "perfect", covered: ["名前", "出身", 3, "", "a", "b", "c", "d"], missed: "x", fixes: [{ said: "I am make apps", better: "I make apps.", note: "am は不要" }, { better: "日本語" }, {}, { better: "A." }, { better: "B." }], good: "名前をはっきり言えた", tip: "最後に How about you? を", better: "やり直し" });
  assert.equal(r.grade, "ok");
  assert.equal(r.covered.length, 6);
  assert.deepEqual(r.missed, []);
  assert.deepEqual(r.fixes.map((f) => f.better), ["I make apps.", "A.", "B."]);
  assert.equal(r.better, "");
  assert.equal(T.cleanCheck(null).grade, "ok");
});

test("記録：新しい順に直近10回、話した英文そのものは残さない", () => {
  let saved = {};
  for (let i = 0; i < 12; i++) saved = { tries: T.addTry(saved, { at: String(i), seconds: 30, words: 60, grade: "ok", covered: [], missed: [], better: "secret", fixes: [] }) };
  assert.equal(saved.tries.length, T.MAX_TRIES);
  assert.equal(saved.tries[0].at, "11");
  assert.equal(saved.tries[0].better, undefined);
});

test("1分あたりの語数：5秒未満・0語は出さない", () => {
  assert.equal(T.wpm(60, 30), 120);
  assert.equal(T.wpm(10, 4), null);
  assert.equal(T.wpm(0, 30), null);
});
