const test = require("node:test");
const assert = require("node:assert");
const P = require("../src/phrase.js");

test("保存：英語の表現を整え、ID・日付（日本時間）を付ける", () => {
  const r = P.cleanPhrase({ text: "  How is that   billed ", ja: "それはどう課金されますか？", scene: "ブースで質問する", sceneId: "booth", from: "review" }, Date.parse("2026-11-07T15:30:00Z"));
  assert.ifError(r.error);
  assert.equal(r.item.text, "How is that billed.");
  assert.match(r.item.id, /^p[a-z0-9]{4,20}$/);
  assert.equal(r.item.added, "2026-11-08");
  assert.equal(r.item.from, "review");
  assert.equal(P.cleanPhrase({ text: "Could you say that again?" }).item.text, "Could you say that again?", "記号で終わっていればそのまま");
  assert.equal(P.cleanPhrase({ text: "Thanks a lot!", from: "x" }).item.from, "review", "from は決まった値だけ");
});

test("保存：日本語・1語・長すぎる文は断る", () => {
  assert.equal(P.cleanPhrase(null).error, "body");
  assert.equal(P.cleanPhrase({ text: "ありがとう" }).error, "text");
  assert.equal(P.cleanPhrase({ text: "Thanks" }).error, "length");
  assert.equal(P.cleanPhrase({ text: Array(31).fill("word").join(" ") }).error, "length");
});

test("重複：大文字小文字・記号の違いは同じ表現とみなす", () => {
  const ex = [{ id: "p1", text: "How is that billed?" }];
  assert.equal(P.findDuplicate(ex, "how is that billed.").id, "p1");
  assert.equal(P.findDuplicate(ex, "How is it billed?"), null);
});

test("言い換えから保存したときは、直す前の言い方も残す", () => {
  const r = P.cleanPhrase({ text: "I have a question.", before: "I have question.", from: "correction" });
  assert.equal(r.item.before, "I have question.");
  assert.equal(P.cleanPhrase({ text: "Thanks a lot!" }).item.before, "");
});

test("あとから付ける訳：日本語を含むときだけ受け付ける", () => {
  assert.equal(P.cleanTranslation({ ja: "  もう一度言ってもらえますか？ " }), "もう一度言ってもらえますか？");
  assert.equal(P.cleanTranslation({ ja: "Could you say that again?" }), "");
  assert.equal(P.cleanTranslation({}), "");
  assert.equal(P.cleanTranslation(null), "");
  const m = P.translateMessages({ text: "Could you say that again?", scene: "カフェ" });
  assert.equal(m.length, 2);
  assert.match(m[1].content, /Could you say that again\?/);
});

test("つなぎ言葉（uh・um・er・erm）を取り除く。uh-huh・hmm・err・umbrella は残す（v0.36.0）", () => {
  assert.equal(P.stripFillers("Hi, uh, I have a question about prompt injection."), "Hi, I have a question about prompt injection.");
  assert.equal(P.stripFillers("Uh, I think so."), "I think so.");
  assert.equal(P.stripFillers("Um I mean, yes."), "I mean, yes.");
  assert.equal(P.stripFillers("So, erm, what about the ER visit?"), "So, what about the ER visit?");
  assert.equal(P.stripFillers("Uh-huh, that works."), "Uh-huh, that works.");
  assert.equal(P.stripFillers("Hmm, let me think."), "Hmm, let me think.");
  assert.equal(P.stripFillers("To err is human."), "To err is human.");
  assert.equal(P.stripFillers("The umbrella is here."), "The umbrella is here.");
  assert.equal(P.cleanPhrase({ text: "Hi, uh, I have a question" }).item.text, "Hi, I have a question.");
});

test("フレーズを直す：英文・訳を変え、id・場面・追加日は残す（v0.36.0）", () => {
  const item = { id: "pabc123", text: "Hi, uh, I have a question.", ja: "", before: "", scene: "質疑応答", sceneId: "qa", from: "review", added: "2026-12-01" };
  const r = P.editPhrase(item, { text: "Hi, I have a question about prompt injection", ja: "プロンプトインジェクションについて質問があります。" });
  assert.equal(r.item.id, "pabc123");
  assert.equal(r.item.text, "Hi, I have a question about prompt injection.");
  assert.equal(r.item.ja, "プロンプトインジェクションについて質問があります。");
  assert.equal(r.item.scene, "質疑応答");
  assert.equal(r.item.added, "2026-12-01");
  assert.match(r.item.edited, /^\d{4}-\d{2}-\d{2}$/);
  assert.equal(P.editPhrase(item, { text: "Hi uh", ja: "" }).error, "length");
  assert.equal(P.editPhrase(item, { text: "質問があります", ja: "" }).error, "text");
  assert.equal(P.editPhrase(item, { text: "I have a question.", ja: "question" }).error, "ja");
  assert.equal(P.editPhrase(item, { text: "I have a question.", ja: "" }).item.ja, "");
});
