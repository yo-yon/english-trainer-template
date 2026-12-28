// 持ちネタ（Phase 2e、v0.33.0）：自己紹介・仕事など、会話でよく聞かれる話題を、台本なしで言えるようにする練習。
// 日本語メモ → AI が30〜60秒の台本 → シャドーイング（フレーズ帳と同じ仕組み）→ 台本なしで話す → AI が台本と比べて指摘。
// API の窓口は functions/index.js。ここは外部に接続しない純粋な処理だけを置く（テストしやすくするため）。

const clip = (s, n) => String(s == null ? "" : s).replace(/\s+/g, " ").trim().slice(0, n);
const clipMemo = (s, n) => String(s == null ? "" : s).replace(/\r\n?/g, "\n").replace(/[ \t]+/g, " ").replace(/\n{3,}/g, "\n\n").trim().slice(0, n);
const hasJa = (s) => /[぀-ヿ一-鿿]/.test(s);
const MAX_MEMO = 800;
const MAX_SPOKEN = 2000; // 90秒話しても収まる文字数
const MAX_SENTENCES = 10;
const MAX_TRIES = 10; // 話した記録は話題ごとに直近10回だけ残す

/** 話題。cue は台本なしで話す前に読み上げる、相手からの問いかけ */
const TOPICS = [
  { id: "intro", emoji: "👋", title: "自己紹介", cue: "Hi, I don't think we've met. Could you tell me a little about yourself?", hint: "名前、出身・住んでいる所、仕事、今回来た理由など" },
  { id: "job", emoji: "💼", title: "仕事の説明", cue: "So, what do you do?", hint: "役割、ふだんの仕事、得意なこと" },
  { id: "company", emoji: "🏢", title: "会社・チームの紹介", cue: "What does your company do?", hint: "会社の分野、お客さま、自分のチームの役割" },
  { id: "project", emoji: "🛠️", title: "今取り組んでいること", cue: "What are you working on these days?", hint: "作っているもの、使っている製品、うまくいったこと・困っていること" },
  { id: "conference", emoji: "🎤", title: "カンファレンスに来た理由・良かったセッション", cue: "What brings you to the conference? Have you enjoyed any sessions so far?", hint: "来た目的、良かったセッションとその理由、持ち帰りたいこと" },
  { id: "hobby", emoji: "🌿", title: "休日・趣味", cue: "What do you like to do outside of work?", hint: "休日の過ごし方、家族、好きなこと" },
];
const topicOf = (id) => TOPICS.find((t) => t.id === id) || null;

const CONTEXT =
  "The learner is a Japanese IT engineer at an intermediate English level (around CEFR B1) who attends international tech conferences and wants to talk with people there.";

/** 台本を作るメッセージ */
function scriptMessages(topic, memo) {
  return [
    {
      role: "system",
      content:
        `${CONTEXT}\nWrite a short script the learner can memorize and say out loud when someone asks: "${topic.cue}"\n` +
        "Rules:\n" +
        "- Use ONLY the facts in the learner's Japanese notes. Never invent names, numbers, companies, products, places, or experiences. If the notes are thin, keep the script short rather than adding details.\n" +
        "- First person, natural spoken English, simple and common words (B1), friendly tone. It should take 30 to 60 seconds to say (about 70 to 140 words).\n" +
        "- 4 to 8 sentences. Each sentence must have 3 to 25 words. No lists, no headings, no emojis.\n" +
        "- Keep product and company names as written in the notes (for example Power Platform, Copilot Studio).\n" +
        "- End with a short question back to the other person when it fits (for example \"How about you?\").\n" +
        "- Also give 3 to 5 key phrases (2 to 5 words each, taken from the script) that help the learner remember the flow.\n" +
        'Return only JSON: {"sentences": [{"en": "...", "ja": "自然な日本語訳"}], "keys": ["..."]}',
    },
    { role: "user", content: `Topic: ${topic.title}\nLearner's notes (Japanese):\n${memo}` },
  ];
}

/** 台本の検査。文が2つに満たなければ null */
function cleanScript(o) {
  const sentences = (Array.isArray(o && o.sentences) ? o.sentences : [])
    .map((s) => ({ en: clip(s && s.en, 240), ja: clip(s && s.ja, 200) }))
    .filter((s) => {
      const n = s.en.split(/\s+/).filter(Boolean).length;
      return s.en && !hasJa(s.en) && /[a-z]/i.test(s.en) && n >= 2 && n <= 30;
    })
    .map((s) => ({ en: /[.?!]$/.test(s.en) ? s.en : s.en + ".", ja: hasJa(s.ja) ? s.ja : "" }))
    .slice(0, MAX_SENTENCES);
  if (sentences.length < 2) return null;
  const text = sentences.map((s) => s.en.toLowerCase()).join(" ");
  const keys = (Array.isArray(o && o.keys) ? o.keys : []).map((k) => clip(k, 60)).filter((k) => k && !hasJa(k) && text.includes(k.toLowerCase().replace(/[.?!]$/, ""))).slice(0, 5);
  return { sentences, keys };
}

/** 台本なしで話した内容を、台本と比べるメッセージ */
function checkMessages(topic, script, spoken, seconds) {
  return [
    {
      role: "system",
      content:
        `${CONTEXT}\nThe learner prepared a script for the question "${topic.cue}" and has just answered it WITHOUT looking at the script. ` +
        "The answer comes from speech recognition, so ignore capitalization, punctuation, and likely recognition errors. " +
        "The learner does not need to repeat the script word for word: saying the same content in their own words is good.\n" +
        "Return only JSON with these fields (all Japanese text short and plain):\n" +
        '- "grade": "great" (natural and covers the main points), "ok" (gets the message across but misses points or has noticeable mistakes), or "retry" (hard to understand or most points are missing)\n' +
        '- "covered": the main points of the script the learner said, in Japanese, at most 6 items, each under 30 characters\n' +
        '- "missed": the main points of the script the learner did not say, in Japanese, at most 6 items, each under 30 characters\n' +
        '- "fixes": up to 3 of the most useful corrections, [{"said": "the learner\'s words", "better": "natural English", "note": "日本語40文字以内"}]. Do not correct recognition errors or tiny slips.\n' +
        '- "good": one thing the learner did well, in Japanese, under 50 characters\n' +
        '- "tip": one concrete thing to try next time, in Japanese, under 60 characters\n' +
        '- "better": the learner\'s answer rewritten as natural spoken English that keeps the learner\'s own content (at most 140 words)',
    },
    {
      role: "user",
      content: `Script:\n${script.map((s) => s.en).join(" ")}\n\nLearner's answer (${seconds ? `about ${seconds} seconds` : "length unknown"}):\n${spoken}`,
    },
  ];
}

/** 指摘の整形 */
function cleanCheck(o) {
  const grade = ["great", "ok", "retry"].includes(o && o.grade) ? o.grade : "ok";
  const list = (a, n) => (Array.isArray(a) ? a : []).map((x) => clip(x, 60)).filter(Boolean).slice(0, n);
  const fixes = (Array.isArray(o && o.fixes) ? o.fixes : [])
    .map((f) => ({ said: clip(f && f.said, 200), better: clip(f && f.better, 240), note: clip(f && f.note, 80) }))
    .filter((f) => f.better && !hasJa(f.better))
    .slice(0, 3);
  const better = clip(o && o.better, 1200);
  return { grade, covered: list(o && o.covered, 6), missed: list(o && o.missed, 6), fixes, good: clip(o && o.good, 80), tip: clip(o && o.tip, 100), better: hasJa(better) ? "" : better };
}

/**
 * リクエストの検査。action：script（台本を作る）／check（台本なしで話した内容を見る）／memo（メモだけ保存）
 * saved：Table に保存している、その話題の記録（なければ null）。不正なら { error }
 */
function prepare(b, saved) {
  if (!b || typeof b !== "object") return { error: "body" };
  const topic = topicOf(b.topic);
  if (!topic) return { error: "topic" };
  if (b.action === "memo" || b.action === "script") {
    const memo = clipMemo(b.memo, MAX_MEMO);
    if (b.action === "memo") return { topic, memo };
    if (memo.length < 10) return { error: "memo" };
    return { topic, memo, messages: scriptMessages(topic, memo), maxTokens: 1500 };
  }
  if (b.action === "check") {
    const script = saved && Array.isArray(saved.script) ? saved.script : [];
    if (!script.length) return { error: "no_script" };
    const spoken = clip(b.spoken, MAX_SPOKEN);
    if (spoken.split(/\s+/).filter(Boolean).length < 3) return { error: "spoken" };
    const seconds = Math.max(0, Math.min(600, Math.round(+b.seconds || 0)));
    return { topic, spoken, seconds, messages: checkMessages(topic, script, spoken, seconds), maxTokens: 1500 };
  }
  return { error: "action" };
}

/** 話した記録を足す（新しい順、直近 MAX_TRIES 回）。文字そのものは保存せず、長さと判定だけ残す */
function addTry(saved, t) {
  const tries = [{ at: t.at, seconds: t.seconds, words: t.words, grade: t.grade, covered: t.covered, missed: t.missed }, ...((saved && saved.tries) || [])];
  return tries.slice(0, MAX_TRIES);
}

/** 1分あたりの語数（話した長さが分かるときだけ） */
function wpm(words, seconds) {
  return seconds >= 5 && words > 0 ? Math.round((words / seconds) * 60) : null;
}

module.exports = { TOPICS, topicOf, prepare, cleanScript, cleanCheck, addTry, wpm, scriptMessages, checkMessages, MAX_TRIES, MAX_MEMO };
