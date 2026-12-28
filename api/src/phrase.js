// フレーズ帳（Phase 2b）：会話の振り返りや場面の「使えるフレーズ」から保存した英語の表現。
// Table のパーティション phrase に保存し、画面ではシャドーイングの文として出題する。
const MAX_PHRASES = 500;
const clip = (s, n) => String(s == null ? "" : s).replace(/\s+/g, " ").trim().slice(0, n);
const hasJa = (s) => /[぀-ヿ一-鿿]/.test(s);
const norm = (s) => String(s || "").toLowerCase().replace(/[^a-z0-9 ]/g, " ").replace(/\s+/g, " ").trim();
const FROM = ["review", "correction", "scene", "hint", "tools", "story"];

/** つなぎ言葉（uh・um・er・erm など）を取り除く（v0.36.0）。uh-huh・like・you know は意味があることがあるので残す */
function stripFillers(t) {
  const out = String(t || "")
    .replace(/(^|[\s,(])(?:[Uu]h+|[Uu]m+|[Uu]hm+|[Ee]r(?:m+)?)(?![\w'-])\s*,?/g, "$1")
    .replace(/\s+([,.?!])/g, "$1").replace(/,\s*([,.?!])/g, "$1").replace(/^[\s,]+/, "").replace(/\s+/g, " ").trim();
  return out ? out[0].toUpperCase() + out.slice(1) : "";
}
/** 英文を検査して保存する形にする。不正なら { error } */
function cleanText(raw) {
  const text = stripFillers(clip(raw, 200));
  if (!text || hasJa(text) || !/[a-z]/i.test(text)) return { error: "text" };
  const n = text.split(/\s+/).length;
  if (n < 2 || n > 30) return { error: "length" };
  return { text: /[.?!]$/.test(text) ? text : text + "." };
}

/** 保存のリクエストを検査し、保存する形にする。不正なら { error } */
function cleanPhrase(b, now = Date.now()) {
  if (!b || typeof b !== "object") return { error: "body" };
  const t = cleanText(b.text);
  if (t.error) return t;
  const ja = clip(b.ja, 200);
  return {
    item: {
      id: "p" + now.toString(36) + Math.random().toString(36).slice(2, 5),
      text: t.text,
      ja,
      before: clip(b.before, 200), // 言い換えから保存したとき、直す前の自分の言い方（思い出す練習の手がかり）
      scene: clip(b.scene, 40) || "フレーズ帳",
      sceneId: clip(b.sceneId, 40),
      from: FROM.includes(b.from) ? b.from : "review",
      added: new Date(now + 9 * 3600 * 1000).toISOString().slice(0, 10), // 日本時間の日付
    },
  };
}

/** 保存済みの表現の英文・訳を直す（v0.36.0）。id・場面・追加日・練習の記録はそのまま。不正なら { error } */
function editPhrase(item, b) {
  if (!item || !b || typeof b !== "object") return { error: "body" };
  const t = cleanText(b.text);
  if (t.error) return t;
  const ja = clip(b.ja, 200);
  if (ja && !hasJa(ja)) return { error: "ja" };
  return { item: { ...item, text: t.text, ja, edited: new Date(Date.now() + 9 * 3600 * 1000).toISOString().slice(0, 10) } };
}

/** すでに同じ表現があればそれを返す */
function findDuplicate(existing, text) {
  const k = norm(text);
  return existing.find((p) => norm(p.text) === k) || null;
}

/** 訳のない表現に、あとから日本語訳を付けるための AI への指示 */
function translateMessages(item) {
  return [
    {
      role: "system",
      content:
        "You translate short spoken English phrases for a Japanese learner. " +
        "Give one natural Japanese translation that fits casual conversation. Keep it under 60 Japanese characters. " +
        'Return only JSON: {"ja": "..."}',
    },
    { role: "user", content: `Scene: ${clip(item.scene, 40) || "conversation"}\nPhrase: ${clip(item.text, 200)}` },
  ];
}

/** AI の訳を検査する。日本語が含まれていなければ空 */
function cleanTranslation(o) {
  const ja = clip(o && o.ja, 200);
  return hasJa(ja) ? ja : "";
}

module.exports = { cleanPhrase, editPhrase, stripFillers, findDuplicate, translateMessages, cleanTranslation, MAX_PHRASES, norm };
