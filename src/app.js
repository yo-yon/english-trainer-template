(() => {
"use strict";
const $ = (id) => document.getElementById(id);
const S = window.SRS;
const M = window.MOUTH; // お手本の口の動き（src/mouth.js）
const APP_VERSION = "0.44.0";
try { document.getElementById("app-ver").textContent = "v" + APP_VERSION; } catch (e) {}
const SPK = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 9v6h4l5 4V5L8 9H4z" fill="currentColor" stroke="none"/><path d="M16 9a4 4 0 0 1 0 6"/><path d="M18.5 6.5a8 8 0 0 1 0 11"/></svg>';
const SLOW = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M4 9v6h4l5 4V5L8 9H4z" fill="currentColor" stroke="none"/><circle cx="18" cy="12" r="3"/></svg>';
const MIC = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3"/></svg>';

/* ---------- 状態 ---------- */
let data = { words: [], sentences: [], phrases: [], cards: { word: {}, sentence: {}, compose: {}, dict: {} }, settings: {} };
let loaded = false;
const defaults = { newPerDay: 5, newSentencesPerDay: 5, reviewCapWord: 30, reviewCapSent: 10, revWordLog: { date: "", count: 0 }, revSentLog: { date: "", count: 0 }, composePerDay: 5, dictPerDay: 3, newLog: { date: "", count: 0 }, newSentLog: { date: "", count: 0 }, composeLog: { date: "", count: 0 }, dictLog: { date: "", count: 0 }, quiz: { total: 0, correct: 0 }, hideText: false, strictness: "strict", prosody: false };
const st = () => data.settings;
const TALK_GOAL = 1; // 1日の会話の目安（回）。上の「会話」の数は今日の残り

/* ---------- 共通 ---------- */
function esc(s) { return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c])); }
function showBanner(t) { const b = $("banner"); b.textContent = t; b.hidden = !t; }
async function api(path, opt = {}) {
  const r = await fetch("/api/" + path, { headers: { "Content-Type": "application/json" }, ...opt });
  if (r.status === 401 || r.status === 403) { location.href = "/login"; throw new Error("auth"); }
  if (!r.ok) throw Object.assign(new Error("api " + r.status), { status: r.status });
  if (r.status === 204) return null;
  try { return await r.json(); } catch (e) { return null; }
}
/* 保存は順番に流す（スマホとPCの同期はサーバー側の最新が正） */
let chain = Promise.resolve();
function queueSave(fn) {
  chain = chain.then(fn).catch(() => showBanner("保存できませんでした。通信状況を確認してから、もう一度操作してください。"));
}
function saveCard(kind, id) { const c = data.cards[kind][id]; queueSave(() => api(`card/${kind}/${encodeURIComponent(id)}`, { method: "PUT", body: JSON.stringify(c) })); }
let settingsTimer = null;
function saveSettings() { clearTimeout(settingsTimer); settingsTimer = setTimeout(() => queueSave(() => api("settings", { method: "PUT", body: JSON.stringify(st()) })), 400); }
/* 定着率：7日以上あけた復習の結果を、週ごとに設定へ記録する（単語・文・瞬間作文・ディクテーション） */
function noteRetention(kind, prev, g) { if (S.recordRetention((st().retention = st().retention || {}), kind, prev, g)) saveSettings(); }
/** 今日の数（日付が変わっていれば0） */
const todayLog = (key) => (st()[key] && st()[key].date === S.ymd() ? st()[key].count : 0);
/** 期限が来ていた復習か（その場の出し直しや、時期の来ていない追加の練習は数えない） */
const wasDue = (card) => !!(card && (card.due || 0) <= S.startOfDay());
function bumpLog(key) { const today = S.ymd(); if (!st()[key] || st()[key].date !== today) st()[key] = { date: today, count: 0 }; st()[key].count++; }

/* ---------- 読み上げ：Azure ニューラル音声（女性）。使えないときだけブラウザ内蔵 ---------- */
let voice = null;
function pickVoice() {
  try {
    const vs = speechSynthesis.getVoices().filter((v) => /^en[-_]US/i.test(v.lang));
    voice = vs.find((v) => /Google|Natural|Samantha|Aria|Jenny/i.test(v.name)) || vs[0] || null;
  } catch (e) {}
}
try { pickVoice(); speechSynthesis.onvoiceschanged = pickVoice; } catch (e) {}
function browserSay(text, rate) {
  try {
    speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(text);
    u.lang = "en-US"; u.rate = rate || 0.9; if (voice) u.voice = voice;
    speechSynthesis.speak(u);
  } catch (e) { showBanner("このブラウザでは音声読み上げが使えません。"); }
}

/* 再生は Web Audio で行う（AudioContext は録音にも使う）。
   出力先を明示的に選んだときだけ <audio> 要素で再生する（setSinkId は <audio> 要素にしかない）。
   iPhone では <audio> 要素で再生した後、録音が無音になったため（v0.5.2）、既定では使わない */
let audioCtx = null, playing = null, compareTimer = null; // compareTimer：聞き比べでお手本を鳴らす待ち
const player = new Audio();
player.setAttribute("playsinline", ""); player.preload = "auto";
let playerUnlocked = false;
// 無音の短い WAV（タップの中で一度鳴らしておくと、後から非同期で再生しても止められにくい）
const SILENT_WAV = (() => {
  const n = 800, b = new DataView(new ArrayBuffer(44 + n * 2));
  const w = (o, s) => [...s].forEach((c, i) => b.setUint8(o + i, c.charCodeAt(0)));
  w(0, "RIFF"); b.setUint32(4, 36 + n * 2, true); w(8, "WAVEfmt "); b.setUint32(16, 16, true); b.setUint16(20, 1, true); b.setUint16(22, 1, true);
  b.setUint32(24, 8000, true); b.setUint32(28, 16000, true); b.setUint16(32, 2, true); b.setUint16(34, 16, true); w(36, "data"); b.setUint32(40, n * 2, true);
  return URL.createObjectURL(new Blob([b.buffer], { type: "audio/wav" }));
})();
function unlockAudio() {
  try {
    if (!audioCtx) audioCtx = new (window.AudioContext || window.webkitAudioContext)();
    if (audioCtx.state === "suspended") audioCtx.resume();
  } catch (e) {}
  if (!playerUnlocked && useSink()) {
    playerUnlocked = true;
    try { player.src = SILENT_WAV; const p = player.play(); if (p) p.catch(() => { playerUnlocked = false; }); } catch (e) { playerUnlocked = false; }
  }
}
function stopAudio() {
  stopMouth();
  clearTimeout(compareTimer); compareTimer = null;
  try { playing && playing.stop(); } catch (e) {} playing = null;
  try { player.pause(); } catch (e) {}
  try { speechSynthesis.cancel(); } catch (e) {}
}

/* ---------- 出力先（スピーカー／受話口など）。setSinkId に対応した端末だけ選べる ---------- */
const OUT_KEY = "et-output";
const canPickOutput = typeof HTMLMediaElement !== "undefined" && "setSinkId" in HTMLMediaElement.prototype;
let outputs = [];        // enumerateDevices の audiooutput
let lastPeak = null, lastMaxDb = null, lastStats = null, lastVariantDiag = ""; // 直近の録音の最大音量・長さ・周波数（診断用）
let lastSinkError = "";
const savedOutput = () => { try { return localStorage.getItem(OUT_KEY) || ""; } catch (e) { return ""; } };
async function refreshOutputs() {
  try { outputs = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === "audiooutput"); } catch (e) { outputs = []; }
  return outputs;
}
async function applySink() {
  if (!canPickOutput) return;
  const id = savedOutput();
  try { if (player.sinkId !== id) await player.setSinkId(id); lastSinkError = ""; }
  catch (e) { lastSinkError = String((e && e.name) || e); }
}
function outputSelectHTML(id) {
  if (!canPickOutput || outputs.length < 2) return "";
  const cur = savedOutput();
  return `<label class="note" for="${id}" style="display:flex;gap:6px;align-items:center">音の出力先
    <select id="${id}"><option value="">端末におまかせ</option>${outputs.map((d, i) => `<option value="${esc(d.deviceId)}" ${d.deviceId === cur ? "selected" : ""}>${esc(d.label || "出力先 " + (i + 1))}</option>`).join("")}</select></label>`;
}
function diagText() {
  const as = navigator.audioSession;
  return [
    `アプリ: v${APP_VERSION}`,
    `ブラウザ: ${navigator.userAgent}`,
    `出力先の選択 (setSinkId): ${canPickOutput ? "対応" : "非対応"}`,
    `選んでいる出力先: ${savedOutput() ? (outputs.find((d) => d.deviceId === savedOutput())?.label || "（一覧にない）") : "端末におまかせ"}`,
    `今の出力先 (sinkId): ${canPickOutput ? (player.sinkId ? player.sinkId.slice(0, 8) + "…" : "既定") : "-"}${lastSinkError ? "　切り替え失敗: " + lastSinkError : ""}`,
    `出力先の一覧: ${outputs.length ? outputs.map((d, i) => d.label || "名前なし " + (i + 1)).join(" / ") : "なし（録音を一度すると取れることがあります）"}`,
    `再生方法: ${usePlayer && useSink() ? "<audio> 要素（出力先を指定）" : "Web Audio"}`,
    `Audio Session: ${as ? as.type : "非対応"}`,
    `マイクの感度: ${(MIC_GAINS.find(([v]) => v === micGain()) || [])[1]}`,
    `直近の録音の最大音量: ${lastPeak == null ? "まだ録音していません" : (lastPeak * 100).toFixed(1) + "%（平均音量の最大 " + (isFinite(lastMaxDb) ? lastMaxDb.toFixed(0) : "-") + "dB、目安 " + OK_DB + "dB）"}`,
    `直近の録音の長さと周波数: ${lastStats ? `送った音声 ${lastStats.sentSec}秒・実際 ${lastStats.wallSec}秒、処理 ${lastStats.ctxRate}Hz／マイク ${lastStats.trackRate || "不明"}Hz（録音開始時の状態 ${lastStats.ctxState}）。${profText(lastStats.prof, lastStats.gain)}（${lastStats.ok ? "評価できた" : "評価できなかった"}）` : "-"}`,
    `直近の聞き取れなかった録音: ${recDiag ? recDiagText(recDiag) : "なし"}`,
    `設定を変えた再評価（直近）: ${lastVariantDiag || "なし"}`,
  ].join("\n");
}
function bindOutputSelect(id, rerender) {
  const el = $(id); if (!el) return;
  el.onchange = async (e) => {
    try { localStorage.setItem(OUT_KEY, e.target.value); } catch (er) {}
    await applySink();
    if (lastSinkError) showBanner("この出力先には切り替えられませんでした（" + lastSinkError + "）。");
    rerender();
  };
}
/* iPhone（Safari・Chrome とも WebKit）：マイクを使うと通話用の状態になり、出力が受話口に切り替わる。
   対応している端末では、再生前に「再生用」、録音前に「録音用」と明示する（navigator.audioSession） */
function setAudioSession(type) { try { if (navigator.audioSession && navigator.audioSession.type !== type) navigator.audioSession.type = type; } catch (e) {} }
/* 録音後、受話口に向いたままの AudioContext を捨てる。次のタップで作り直す（decode 済みの音声も作り直し。音声データは端末に保存済みなので課金はない） */
function resetOutput() {
  stopAudio();
  try { audioCtx && audioCtx.close(); } catch (e) {}
  audioCtx = null; memAudio.clear();
  setAudioSession("playback");
}
async function playBuffer(buf) {
  stopAudio();
  setAudioSession("playback");
  const src = audioCtx.createBufferSource();
  src.buffer = buf; src.connect(audioCtx.destination); src.start(); playing = src;
  // 鳴り始めからの時間（ミリ秒）。口の動きを音に合わせるのに使う
  const ctx = audioCtx, t0 = ctx.currentTime, lag = ctx.outputLatency || ctx.baseLatency || 0;
  return () => (ctx.currentTime - t0 - lag) * 1000;
}
/* mp3 を <audio> 要素で再生。再生できないとき（自動再生の制限など）は Web Audio に切り替える */
const memUrl = new Map();            // 端末内の再生済み音声（Blob URL。AudioContext を作り直しても使える）
let usePlayer = true;                 // <audio> 要素が再生できない環境では false にする
function useSink() { return canPickOutput && !!savedOutput(); }
async function playMp3(key, bytes) {
  if (usePlayer && useSink()) {
    try {
      let url = memUrl.get(key);
      if (!url) { url = URL.createObjectURL(new Blob([bytes], { type: "audio/mpeg" })); memUrl.set(key, url); }
      stopAudio();
      setAudioSession("playback");
      await applySink();
      player.src = url;
      await player.play();
      return () => player.currentTime * 1000;
    } catch (e) {
      if (!/NotAllowed|NotSupported/i.test(String((e && e.name) || e))) throw e;
      usePlayer = false; // 以後は Web Audio で再生
    }
  }
  if (memAudio.has(key)) return playBuffer(memAudio.get(key));
  if (!bytes) bytes = await (await fetch(memUrl.get(key))).arrayBuffer();
  const buf = await audioCtx.decodeAudioData(bytes.slice(0));
  memAudio.set(key, buf);
  return playBuffer(buf);
}

/* 速さは3段階。通常はタグなし（SSMLのタグも課金文字数に入るため） */
// 読み上げの速さ：ふつう（0.9）／ゆっくり（0.7 → -25%）／単語のゆっくり（0.55〜0.6 → -40%）／さらにゆっくり（0.5 → -50%）
// -50%（0.5倍）は Azure の読み上げで指定できる一番遅い速さ（SSML の prosody rate は 0.5〜2倍）
const rateKey = (r) => (!r || r >= 0.85 ? "n" : r >= 0.65 ? "s" : r >= 0.55 ? "xs" : "xxs");
const RATE_PCT = { s: "-25%", xs: "-40%", xxs: "-50%" };
const xmlEsc = (s) => String(s).replace(/[<>&'"]/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", "'": "&apos;", '"': "&quot;" }[c]));
const memAudio = new Map();          // 端末内の再生済み音声（AudioBuffer）
const CACHE = "tts-v1";
let ttsRecent = [];                  // F0 は 60秒あたり20回まで → 18回で止める
let ttsDisabledUntil = 0;            // 429 や無料枠超過のときは一時的にブラウザ内蔵へ
let ttsWarned = false;

async function synthAzure(text, rk) {
  const SDK = window.SpeechSDK;
  const tk = await speechToken();
  const cfg = SDK.SpeechConfig.fromAuthorizationToken(tk.token, tk.region);
  cfg.speechSynthesisOutputFormat = SDK.SpeechSynthesisOutputFormat.Audio24Khz48KBitRateMonoMp3;
  const v = tk.voice || "en-US-AvaNeural";
  const body = rk === "n" ? xmlEsc(text) : `<prosody rate="${RATE_PCT[rk]}">${xmlEsc(text)}</prosody>`;
  const ssml = `<speak version="1.0" xmlns="http://www.w3.org/2001/10/synthesis" xml:lang="en-US"><voice name="${v}">${body}</voice></speak>`;
  const synth = new SDK.SpeechSynthesizer(cfg, null); // null = スピーカーに流さず音声データだけ受け取る
  const vis = [];
  synth.visemeReceived = (s, e) => vis.push({ audioOffset: e.audioOffset, visemeId: e.visemeId }); // 口の形の番号と時刻（追加の課金文字数はない）
  try {
    const result = await new Promise((resolve, reject) => synth.speakSsmlAsync(ssml, resolve, reject));
    if (result.reason !== SDK.ResultReason.SynthesizingAudioCompleted) {
      const d = SDK.CancellationDetails.fromResult(result);
      throw Object.assign(new Error(d.errorDetails || "tts_failed"), { details: d.errorDetails || "" });
    }
    countTts(body.length);
    return { bytes: result.audioData, vis: M.cleanEvents(vis) }; // bytes：ArrayBuffer (mp3)
  } finally { try { synth.close(); } catch (e) {} }
}
function countTts(n) {
  const m = S.ymd().slice(0, 7);
  if (!st().tts || st().tts.month !== m) st().tts = { month: m, chars: 0 };
  st().tts.chars += n; saveSettings();
}

/* ---------- お手本の口の動き（v0.42.0） ----------
   口の絵を開いている画面（シャドーイング・苦手な音）で読み上げを押すと、音に合わせて動かす。
   v0.42.0 より前に端末へ保存した音声には口の形の時刻がないので、口の絵を開いて聞いたときだけ作り直す */
const memVis = new Map();            // key → [[ミリ秒, 番号], …]
let mouthRun = 0;                    // 動いている間の番号。止めるときに進める
const mouthWanted = () => !!(st().mouth && [...document.querySelectorAll("[data-mouth-stage]")].some((x) => x.offsetParent));
function drawMouth(p) {
  document.querySelectorAll("[data-mouth-stage]").forEach((x) => { x.querySelector(".mo-front").innerHTML = M.frontSVG(p); x.querySelector(".mo-side").innerHTML = M.sideSVG(p); });
  if (phStage) drawPh(phStage, p);
}
let phStage = null;                  // 読み上げに合わせて動かしている、音ごとの絵
function stopMouth() { if (!mouthRun) return; mouthRun = 0; const el = phStage; phStage = null; drawMouth(M.SHAPES.rest); if (el) restPh(el); }
let mouthSeq = 0;
function runMouth(vis, clock, stage = null) {
  phStage = stage;
  if (stage) phMsg(stage, "読み上げに合わせて動いています");
  const id = (mouthRun = ++mouthSeq), end = vis[vis.length - 1][0] + 300;
  const step = () => {
    if (mouthRun !== id) return;
    const ms = clock();
    if (ms > end) { stopMouth(); return; }
    drawMouth(M.shapeAt(vis, ms));
    requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}
function mouthNote(t) { document.querySelectorAll("[data-mouth-note]").forEach((x) => { x.textContent = t; x.hidden = !t; }); }
function mouthHTML() {
  const on = !!st().mouth;
  return `<div class="mouth"><button class="btn" data-mouth-toggle aria-expanded="${on}">👄 ${on ? "口の動きを閉じる" : "口の動きを見る"}</button>
    ${on ? `<div class="mo-stage" data-mouth-stage role="img" aria-label="お手本の口の動き。左が正面の唇、右が横から見た舌の位置"><div class="mo-front">${M.frontSVG(M.SHAPES.rest)}</div><div class="mo-side">${M.sideSVG(M.SHAPES.rest)}</div></div>
    <p class="note" data-mouth-note hidden style="margin:0"></p>
    <p class="note" style="margin:0">「お手本」「ゆっくり」を押すと、音に合わせて動きます。形は目安です。think の th は、t と同じ形で出ます（本当は舌先を歯に当てます）。</p>` : ""}</div>`;
}
/* 音ごとの口の動き（v0.44.0。v0.43 までは止まった絵）。
   ・開いたとき／「▶ 動きを見る」：その音の動きを、ゆっくり段階ごとに見せる（音は出ない・Azure も使わない）
   ・段階のボタン：その形で止める
   ・同じ枠の中の単語を聞いたとき：読み上げに合わせて動く（say の stage）
   θ は、読み上げの番号が t と同じで舌の形が違って見えるので、単語を聞いたときも音1つ分の動きを出す */
let motion = null;                   // 動かしている { el, raf }
function mouthMotionHTML(ph0) {
  const ph = S.normPh(ph0), m = M.phonemeMotion(ph);
  if (!m) return "";
  const k = m.steps[m.key];
  return `<div class="mo-ph" data-mo-ph="${esc(ph)}">
    <div class="mo-stage" role="img" aria-label="/${esc(ph)}/ の口の動き。左が正面の唇、右が横から見た舌の位置"><div class="mo-front">${M.frontSVG(k.p)}</div><div class="mo-side">${M.sideSVG(k.p, k)}</div></div>
    <ol class="mo-steps">${m.steps.map((x, i) => `<li><button data-mo-step="${i}" class="${i === m.key ? "on" : ""}"><b>${i + 1}</b>${esc(x.cap)}</button></li>`).join("")}</ol>
    <div class="row"><button class="btn sm" data-mo-play>▶ 動きを見る</button><span class="note" data-mo-msg></span></div>
    <p class="note" style="margin:0">${m.steps.some((x) => x.touch) ? "黄色い丸＝付ける場所　" : ""}${m.steps.some((x) => x.air) ? "青い矢印＝息や声の出口　" : ""}形は目安です。</p></div>`;
}
function drawPh(el, p, mark = {}, i = -1) {
  el.querySelector(".mo-front").innerHTML = M.frontSVG(p); el.querySelector(".mo-side").innerHTML = M.sideSVG(p, mark);
  el.querySelectorAll("[data-mo-step]").forEach((b, j) => b.classList.toggle("on", j === i));
}
const phMsg = (el, t) => { const x = el.querySelector("[data-mo-msg]"); if (x) x.textContent = t; };
function restPh(el) { const m = M.phonemeMotion(el.dataset.moPh), k = m.steps[m.key]; phMsg(el, ""); drawPh(el, k.p, k, m.key); }
function stopMotion() { if (!motion) return; const { el, raf } = motion; motion = null; cancelAnimationFrame(raf); restPh(el); }
function playMotion(el, loops = 2) {
  stopMotion();
  const m = M.phonemeMotion(el.dataset.moPh), len = M.motionLength(m) + 300, me = (motion = { el, raf: 0 });
  let t0 = null;
  const frame = (now) => {
    if (motion !== me) return;
    if (!el.isConnected) { motion = null; return; }
    if (t0 == null) t0 = now;
    const ms = now - t0;
    if (ms >= len * loops) { stopMotion(); return; }
    const x = M.motionAt(m, ms % len);
    drawPh(el, x.p, x.mark ? m.steps[x.i] : {}, x.i);
    me.raf = requestAnimationFrame(frame);
  };
  me.raf = requestAnimationFrame(frame);
}
// 開いたら自動で動かす（toggle は親に伝わらないので、捕まえる側で受ける）。「視差効果を減らす」設定の端末では自動では動かさない
document.addEventListener("toggle", (e) => {
  const d = e.target; if (!d.matches || !d.matches("details.guide")) return;
  const el = d.querySelector("[data-mo-ph]"); if (!el) return;
  if (!d.open) { if (motion && motion.el === el) stopMotion(); return; }
  if (!matchMedia("(prefers-reduced-motion:reduce)").matches) playMotion(el);
}, true);
// 押した単語と同じ枠にある、開いている口の絵
function phStageFor(btn) {
  const box = btn.closest("li, .sound");
  return box ? [...box.querySelectorAll("[data-mo-ph]")].find((x) => x.offsetParent) || null : null;
}

async function say(text, rate, stage = null) {
  stopMotion();
  if (stage && stage.dataset.moPh === "θ") { playMotion(stage, 1); stage = null; }
  unlockAudio();
  const rk = rateKey(rate);
  text = S.speakNumbers(text); // お手本の読み方を採点と同じにそろえる
  const key = `${(tokenCache && tokenCache.voice) || "ava"}|${rk}|${text}`;
  const want = !!stage || mouthWanted();
  mouthNote(""); if (stage) phMsg(stage, "");
  const note = (t) => { mouthNote(t); if (stage) phMsg(stage, t); };
  const animate = (clock) => {
    const vis = memVis.get(key);
    if (!want || !clock) return;
    if (vis && vis.length) runMouth(vis, clock, stage); else note("この音声では口の動きを出せませんでした。");
  };
  try {
    if (!audioCtx || !window.SpeechSDK) throw new Error("no_audio");
    const req = new Request("/__tts/" + encodeURIComponent(key)), vreq = new Request("/__vis/" + encodeURIComponent(key));
    if (want && !memVis.has(key)) {
      try { const hit = await (await caches.open(CACHE)).match(vreq); if (hit) memVis.set(key, await hit.json()); } catch (e) {}
    }
    const now = Date.now();
    ttsRecent = ttsRecent.filter((t) => now - t < 60000);
    const canSynth = now >= ttsDisabledUntil && ttsRecent.length < 18;
    const redo = want && !memVis.has(key) && canSynth; // 口の動きが要るのに時刻がない → 音声ごと作り直す
    if (!redo) {
      if (usePlayer && useSink() && memUrl.has(key)) return animate(await playMp3(key, null));
      if (memAudio.has(key) && !(usePlayer && useSink())) return animate(await playBuffer(memAudio.get(key)));
    }
    let bytes = null, old = null;
    try { const hit = await (await caches.open(CACHE)).match(req); if (hit) old = await hit.arrayBuffer(); } catch (e) {}
    if (!redo) bytes = old;
    if (!bytes) {
      if (!canSynth) throw new Error("throttled");
      ttsRecent.push(now);
      try {
        const r = await synthAzure(text, rk);
        bytes = r.bytes; memVis.set(key, r.vis);
        memAudio.delete(key); memUrl.delete(key); // 時刻は作り直した音声のものなので、前の音声は使わない
        try {
          const c = await caches.open(CACHE);
          await c.put(req, new Response(bytes.slice(0), { headers: { "Content-Type": "audio/mpeg" } }));
          await c.put(vreq, new Response(JSON.stringify(r.vis), { headers: { "Content-Type": "application/json" } }));
        } catch (e) {}
      } catch (e) { if (!old) throw e; bytes = old; } // 作り直せなくても、保存済みの音声があれば鳴らす
    }
    return animate(await playMp3(key, bytes));
  } catch (e) {
    const det = String((e && (e.details || e.message)) || e);
    if (/429|Too many|quota|exceed/i.test(det)) ttsDisabledUntil = Date.now() + 60000;
    if (/401|auth/i.test(det)) tokenCache = null;
    if (!ttsWarned && e.message !== "no_audio") { ttsWarned = true; showBanner("Azure の読み上げが一時的に使えないため、ブラウザの読み上げで代わりに再生しています。"); }
    if (want) note("ブラウザの読み上げでは、口の動きは出せません。");
    browserSay(text, rate);
  }
}
const fmtNext = (d) => (d === 0 ? "このあと" : d === 1 ? "明日" : d < 30 ? d + "日後" : Math.round(d / 30) + "か月後");

/* ================= 単語（間隔反復） ================= */
let wQueue = [], wCur = null, revealed = false, wDone = 0, wHeld = 0, wDefer = 0;
/* 1枚の単語の出し方（v0.20.0、v0.21.0 で「聞いて意味を選ぶ」を追加。決め方は srs.js の wordMode）
   mc       ：英語 → 意味を4択で選んでから答えを見る（間違えたら「もう一度」）
   rev      ：一度覚えた単語は逆向き。日本語の意味と例文の穴埋めを見て、英語を声で言う（Speech で判定）
   listen   ：文字を見せずに単語の音だけを聞いて、意味を4択
   listen-ex：文字を見せずに例文の音だけを聞いて、例文の意味を4択
   wPick：4択で選んだもの、wRev：声で答える状態 { state: ask|listening|wrong, heard } */
let wMode = "mc", wChoices = null, wPick = null, wRev = null, wGiveUp = false, wHint = 0; // wHint：「英語で言う」で見たヒントの数（0〜2）
let direct = {};             // 直結の4択の表（src/seed/direct.json）。読めなければ空＝今までどおり日本語で選ぶ
let wCueAt = 0, wMs = 0;     // 音を鳴らした時刻と、選ぶまでの時間（ミリ秒）
const isListen = () => wMode === "listen" || wMode === "listen-ex" || wMode === "direct";
const cueText = () => (wCur ? (wMode === "listen-ex" ? wCur.example : wCur.word) : "");
function setWordCur(w) {
  wCur = w || null; revealed = false; wPick = null; wGiveUp = false; wRev = null; wHint = 0; wCueAt = 0; wMs = 0;
  if (!wCur) return;
  wMode = S.wordMode(data.cards.word[wCur.id], wCur);
  if (wMode === "rev") wRev = { state: "ask", heard: "" };
  wChoices = wMode === "listen-ex" ? S.exampleChoices(wCur, data.words) : wMode === "rev" ? null : S.meaningChoices(wCur, data.words);
  if (S.isDirectTurn(data.cards.word[wCur.id], wCur, direct)) {
    const c = S.directChoices(wCur, data.words, direct);
    if (c) { wMode = "direct"; wChoices = c; wRev = null; }
  }
  // 4択が作れないとき（単語が少ない）は、今までどおり英語を見て答えを見る形にする
  if (isListen() && !wChoices) { wMode = "mc"; wChoices = S.meaningChoices(wCur, data.words); }
}
/* 聞いて意味を選ぶ形のときは、出したらすぐに音を鳴らす（ボタンを押した直後なので自動再生が許される） */
function playListenCue() { if (wCur && isListen() && !revealed) { wCueAt = performance.now(); say(cueText(), 0.9); } }
function buildWordQueue() {
  const q = S.buildQueue(data.words, data.cards.word, st().newLog, st().newPerDay, "category", "tech", "general");
  // 復習待ちが多い日は、新しい単語を止めて復習を先に終わらせる
  const c = S.capNew(q, data.cards.word);
  // 復習は1日の上限まで（v0.32.0）。残りは期限のまま、翌日以降に出す
  const r = S.capReviews(c.queue, data.cards.word, st().reviewCapWord ?? S.REVIEW_CAP.word, todayLog("revWordLog"));
  wQueue = r.queue; wHeld = c.held; wDefer = r.deferred;
  setWordCur(wQueue.shift());
}
/* 今日の残りは、練習のメニュー・全画面の見出し・今日のリングに出す（v0.40.0 で画面上部の数字をやめた） */
function counts() { updateChrome(); }
function stressHTML(s) {
  return String(s || "").split(/([- ])/).map((p) => p === "-" ? '<span class="sep">·</span>' : p === " " ? '<span class="sep">&nbsp;</span>'
    : `<span class="syl ${/[A-Z]/.test(p) && p === p.toUpperCase() ? "on" : ""}">${esc(p.toLowerCase())}</span>`).join("");
}
function exHTML(w) {
  const first = w.word.split(" ")[0].replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const rest = w.word.includes(" ") ? " " + w.word.split(" ").slice(1).join(" ") : "";
  return esc(w.example).replace(new RegExp("\\b(" + first + "\\w*" + rest + ")", "i"), "<mark>$1</mark>");
}
function emptyCard(title, note) { return `<div class="card empty"><h2>${esc(title)}</h2><p class="note">${note}</p></div>`; }

function renderStudy() {
  const v = $("view-study");
  counts();
  if (!loaded) { v.innerHTML = emptyCard("読み込んでいます", "単語と学習記録を取得しています。"); return; }
  if (!data.words.length) { v.innerHTML = emptyCard("まだ単語がありません", "「設定」の「データ管理」→「初期データを取り込む」から、単語と文を入れてください。"); return; }
  if (!wCur) { v.innerHTML = emptyCard("今日の単語は終わりです", (wDone ? wDone + "枚を学習しました。" : "") + (wHeld ? `復習がたまっているので、今日の新しい単語（${wHeld}語）はお休みにしました。` : "") + (wDefer ? `残りの復習${wDefer}語は、明日以降に回します。` : "") + "次はシャドーイングに進みましょう。"); return; }
  const w = wCur, s = data.cards.word[w.id];
  const rev = wMode === "rev";
  let h = `<article class="card" aria-live="polite">
    <div class="row between"><span class="chip">${rev ? "英語で言う" : wMode === "listen" ? "聞いて意味を選ぶ" : wMode === "direct" ? "直結：日本語なしで選ぶ" : wMode === "listen-ex" ? "例文を聞いて意味を選ぶ" : s ? "復習" : "新しい単語"} · ${w.category === "general" ? "一般" : "技術"}</span><span class="note">${esc(w.pos || "")}</span></div>
`;
  if (rev && !revealed) {
    // 逆向き：答え（英単語）は見せず、音も鳴らさない
    const lis = wRev.state === "listening";
    h += `<p class="word-ja">${esc(w.meaning)}</p>
      <div class="ex">${esc(S.cloze(w.word, w.example))}</div><div class="tr">${esc(w.translation)}</div>
      <p class="note" style="margin:0">____ に入る英語を、声に出して言いましょう${w.word.includes(" ") ? `（${w.word.split(" ").length}語）` : ""}。</p>
      ${wHint ? `<p class="hintline">ヒント：<span class="hintword" aria-label="${esc(S.wordHint(w.word, wHint).replace(/_/g, "?"))}">${esc(S.wordHint(w.word, wHint))}</span></p>` : ""}
      ${wRev.state === "wrong" ? `<p class="note" role="alert" style="margin:0;color:var(--again)">「${esc(wRev.heard)}」と聞こえました。${wRev.syn ? `「${esc(wRev.syn)}」は類義語です。____ に入る別の語を言うか、答えを見てください。` : "もう一度言うか、答えを見てください。"}</p>` : ""}
      ${lis ? listenBtn("w-say") : `<button class="btn primary" id="w-say">${MIC}${wRev.state === "wrong" ? "もう一度言う" : "英語で言う"}</button>`}
      ${lis ? `<div class="meter" role="img" aria-label="マイクの音量。縦線を超えれば十分です"><i id="mic-level"></i></div><p class="note" id="mic-label" style="margin:-8px 0 0">マイクを準備しています…</p>` : ""}
      <div class="row">${wHint < 2 ? `<button class="btn" id="w-hint" ${lis ? "disabled" : ""}>💡 ${wHint ? "もう少しヒント" : "ヒント"}</button>` : ""}<button class="btn" id="w-giveup" ${lis ? "disabled" : ""}>分からない（答えを見る）</button><button class="linkbtn" id="w-self" ${lis ? "disabled" : ""}>声を出せないので自分で判定</button></div>
    </article>`;
    v.innerHTML = h;
    $("w-say").onclick = () => (lis ? listenStop && listenStop() : wordListen());
    if ($("w-hint")) $("w-hint").onclick = () => { wHint = Math.min(2, wHint + 1); if (wRev.state === "wrong") wRev.state = "ask"; renderStudy(); };
    $("w-giveup").onclick = () => { wGiveUp = true; revealed = true; renderStudy(); say(w.word, 0.9); };
    $("w-self").onclick = () => { wRev = null; revealed = true; renderStudy(); say(w.word, 0.9); };
    return;
  }
  if (isListen() && !revealed) {
    // 聞いて意味を選ぶ：英語の文字は見せない
    const ex = wMode === "listen-ex", cue = cueText();
    h += `<p class="note" style="margin:0">${ex ? "例文を聞いて、文の意味を選んでください。" : wMode === "direct" ? "音を聞いて、日本語に訳さずに選んでください。" : "音だけを聞いて、意味を選んでください。"}文字は答えのあとに出ます。</p>
      <div class="row">
        <button class="btn primary" data-say="${esc(cue)}">${SPK}聞く</button>
        <button class="btn" data-say="${esc(cue)}" data-rate="0.6">${SLOW}ゆっくり</button>
      </div>
      <div class="opts ${optsClass()}">${wChoices.map((c, i) => `<button class="opt" data-mc="${i}" style="font-family:inherit;font-size:15px">${esc(c.meaning)}</button>`).join("")}</div>
      <div class="row"><button class="linkbtn" id="reveal">分からない（答えを見る）</button><button class="linkbtn" id="w-noaudio">音を出せないので文字で答える</button></div>
    </article>`;
    v.innerHTML = h;
    bindWordChoices(v, w);
    v.querySelectorAll("[data-say]").forEach((b) => b.addEventListener("click", () => { if (!wCueAt) wCueAt = performance.now(); }));
    $("w-noaudio").onclick = () => { wMode = "mc"; wChoices = S.meaningChoices(w, data.words); renderStudy(); };
    return;
  }
  h += `<p class="word">${esc(w.word)}</p>
    <div class="row">
      <button class="btn" data-say="${esc(w.word)}">${SPK}発音を聞く</button>
      <button class="btn" data-say="${esc(w.word)}" data-rate="0.55">${SLOW}ゆっくり</button>
    </div>`;
  if (!revealed) {
    if (wChoices) {
      h += `<p class="note" style="margin:0">意味を選んでください。</p>
        <div class="opts">${wChoices.map((c, i) => `<button class="opt" data-mc="${i}" style="font-family:inherit;font-size:15px">${esc(c.meaning)}</button>`).join("")}</div>
        <button class="linkbtn" id="reveal">分からない（答えを見る）</button></article>`;
    } else {
      h += `<p class="note">意味と類義語を思い出し、発音をまねてから答えを見ましょう。</p>
        <button class="btn primary" id="reveal">答えを見る</button></article>`;
    }
  } else {
    // 4択で間違えた・分からなかった・声で言えなかった → 「もう一度」だけ
    // ヒント2つで言えたときも「もう一度」だけ。ヒント1つなら「難しい」まで（何も見ずに言えたときと同じには扱わない）
    const missed = wGiveUp || (wPick && !wPick.ok) || wHint >= 2;
    const allowed = S.HINT_GRADES[wHint] || S.HINT_GRADES[0];
    const said = rev && wRev && wRev.state === "ok";
    h += `${wPick ? `<div class="opts ${optsClass()}">${wChoices.map((c) => `<div class="opt ${c.id === w.id ? "ok" : c.id === wPick.id ? "ng" : ""}" style="font-family:inherit;font-size:15px;cursor:default">${c.id === w.id ? "✓ " : c.id === wPick.id ? "✕ " : ""}${esc(c.meaning)}</div>`).join("")}</div>` : ""}
      ${directNoteHTML()}
      ${said ? `<p class="note" style="margin:0;color:var(--good)">✓ ${wHint ? `ヒント${wHint}つで` : ""}言えました（「${esc(wRev.heard)}」）</p>` : ""}
      <div class="row between"><div class="ipa">${esc(w.ipa)}</div><button class="fbbtn" data-fb="word" aria-label="この単語の内容を報告">👎 おかしい</button></div>
      <div class="stress" aria-label="強勢: ${esc(w.stress)}">${stressHTML(w.stress)}</div>
      ${w.stressNote ? `<p class="note" style="margin:-8px 0 0">${esc(w.stressNote)}</p>` : ""}
      <dl>
        <dt>意味</dt><dd><b>${esc(w.meaning)}</b></dd>
        <dt>類義語</dt><dd class="syn">${(w.synonyms || []).map((x) => `<button data-say="${esc(x)}">${esc(x)}</button>`).join("")}</dd>
        <dt>例文</dt><dd><div class="ex">${exHTML(w)}</div><div class="tr">${esc(w.translation)}</div>
          <div class="row" style="margin-top:6px"><button class="btn" data-say="${esc(w.example)}">${SPK}例文</button></div></dd>
      </dl>
      ${w.tip ? `<div class="tip"><strong>発音のコツ</strong>${esc(w.tip)}</div>` : ""}
      ${missed
        ? `<p class="note" style="margin:0">${wGiveUp ? "答えを確かめて、" : wHint >= 2 ? "ヒントを2つ見たので、" : "正しい意味を確かめて、"}発音をまねてから次へ進みましょう。少しあとにもう一度出します。</p>
          <div class="grades" style="grid-template-columns:1fr"><button class="g-again" data-grade="again"><span class="lbl">次へ（もう一度）</span><span class="nx">${fmtNext(S.nextState(s, "again").interval)}</span></button></div>`
        : `${wHint ? `<p class="note" style="margin:0">ヒントを見たので「難しい」までにしています。</p>` : ""}<div class="grades"${allowed.length < 4 ? ` style="grid-template-columns:repeat(${allowed.length},1fr)"` : ""}>${[["again", "もう一度"], ["hard", "難しい"], ["good", "覚えた"], ["easy", "簡単"]].filter(([g]) => allowed.includes(g)).map(([g, l]) =>
          `<button class="g-${g}" data-grade="${g}"><span class="lbl">${l}</span><span class="nx">${fmtNext(S.nextState(s, g).interval)}</span></button>`).join("")}</div>`}
    </article>`;
  }
  v.innerHTML = h;
  bindWordChoices(v, w);
}
const optsClass = () => (wMode === "direct" && wChoices && !/[a-z]/i.test(wChoices[0].meaning) ? "emoji" : "");
/* 直結の答え合わせ：選ぶまでの時間と、日本語で選んだときとの平均の比較（3回以上たまってから） */
function directNoteHTML() {
  if (wMode !== "direct" || !wPick) return "";
  const l = st().directLog || {}, a = l.direct, b = l.ja, x = S.directAvg(a), y = S.directAvg(b);
  return `<p class="note" style="margin:0">${wPick.ok && wMs > 0 && wMs <= 15000 ? `⏱ ${(wMs / 1000).toFixed(1)}秒で選べました。` : ""}${a && a.timed >= 3 ? `平均：直結 ${x}秒（${a.n}回中${a.ok}回正解）${b && b.timed >= 3 ? `／日本語 ${y}秒（${b.n}回中${b.ok}回正解）` : ""}` : ""}</p>`;
}
/* 4択と「分からない」のボタン（英語を見て選ぶ・聞いて選ぶで共通） */
function bindWordChoices(v, w) {
  const r = $("reveal"); if (r) r.onclick = () => { if (wChoices) { wGiveUp = true; logDirect(w, false); } revealed = true; renderStudy(); say(w.word, 0.9); };
  v.querySelectorAll("[data-mc]").forEach((b) => (b.onclick = () => {
    const c = wChoices[+b.dataset.mc];
    wPick = { id: c.id, ok: c.id === w.id };
    wMs = wCueAt ? performance.now() - wCueAt : 0;
    logDirect(w, wPick.ok);
    revealed = true; renderStudy(); say(w.word, 0.9);
  }));
}
// 比べるのは、同じくらい覚えた単語（reps 3 以上）を音だけで選んだときだけ
function logDirect(w, ok) {
  if (wMode !== "direct" && wMode !== "listen") return;
  if (((data.cards.word[w.id] || {}).reps || 0) < S.DIRECT_FROM) return;
  st().directLog = S.directLogAdd(st().directLog, wMode === "direct" ? "direct" : "ja", ok, wMs);
  saveSettings();
}
/* 逆向きの単語：英語を声で言って、合っているか判定する（発音の点数は付けない） */
async function wordListen() {
  if (!wCur || !wRev || micBusy()) return;
  if (!window.SpeechSDK) { showBanner("音声認識の部品を読み込めていません。「声を出せないので自分で判定」で進めてください。"); return; }
  stopAudio(); unlockAudio();
  if (!audioCtx) { showBanner("このブラウザでは録音できません。「声を出せないので自分で判定」で進めてください。"); return; }
  const w = wCur;
  wRev.state = "listening"; renderStudy(); showBanner("");
  const text = await listenText(() => renderStudy());
  if (wCur !== w || !wRev) return;
  if (!text) { wRev.state = "ask"; renderStudy(); return; }
  wRev.heard = text.replace(/[.?!]+$/, "");
  if (S.matchSpoken(w.word, text)) { wRev.state = "ok"; revealed = true; renderStudy(); say(w.word, 0.9); }
  else { wRev.state = "wrong"; wRev.syn = S.matchSynonym(w, text); renderStudy(); } // 類義語なら「類義語です」と添える（正解にはしない）
}
function gradeWord(g) {
  const w = wCur; if (!w) return;
  const wasNew = !data.cards.word[w.id];
  if (wasDue(data.cards.word[w.id])) bumpLog("revWordLog"); // 1日の復習の上限に数える
  noteRetention("word", data.cards.word[w.id], wHint ? "again" : g); // ヒントを見た回は、定着率では「覚えていなかった」として数える
  data.cards.word[w.id] = S.nextState(data.cards.word[w.id], g);
  saveCard("word", w.id);
  if (wasNew) { bumpLog("newLog"); saveSettings(); }
  // その場で出し直すのは1回だけ（2回目の「もう一度」は明日に回す）
  if (g === "again" && !wRetried.has(w.id)) { wRetried.add(w.id); wQueue.splice(Math.min(3, wQueue.length), 0, w); }
  wDone++;
  setWordCur(wQueue.shift());
  habitTick("w", wasNew ? "n" : "");
  renderStudy();
  playListenCue();
}

/* ================= シャドーイング＋発音評価 ================= */
let sBestNg = 0;
let sTries = 0, sUnderstood = false; // この文で今回録音した回数と、1回でも「通じた」か（v0.37.0）
let sDetail = false;                 // 点数と改善点を開いているか（次の文でも保つ）
function resetBest() { sBest = null; sBestNg = 0; sTries = 0; sUnderstood = false; }
// 今回の結果での復習の評価。フレーズ帳で「言えなかった」ときは、卒業も含めて「もう一度」のまま
function sentenceGrade(s) {
  const raw = recallOf(s) === "ng" ? "again" : S.gradeFromScore(sBest, sBestNg, st().strictness);
  const tries = S.practiceCount(data.cards.sentence[s.id]) + sTries;
  return { raw, tries, g: recallOf(s) === "ng" ? raw : S.graduate(raw, sUnderstood, tries) };
}
const sRetried = new Set(), wRetried = new Set(); // 今日その場で出し直した文・単語
const sExtra = new Set(); // 苦手な音の練習でシャドーイングに足した文
/* フレーズ帳の文は、先に日本語（または直す前の言い方）から英語を思い出してもらう（検索練習）。
   ask：思い出す → shown：答え合わせ → ok / ng：自己判定（ng なら発音の点にかかわらず明日また出す） */
let sRecall = { id: null, state: "ask" };
const recallOf = (s) => (s && s.phrase ? (sRecall.id === s.id ? sRecall.state : "ask") : "none");
let sHeld = 0, sDefer = 0;
let sQueue = [], sCur = null, sBest = null, sResult = null, sShowJa = false, recording = false, sDone = 0, openWord = -1;
let drill = null; // 単語の発音練習 { sid, w, res, tries, passes, msg }
let drillRec = false; // 単語の練習で録音中（音量メーターを単語の枠に出す）
/* 録音の段階：listen＝聞き取り中（「話し終わった」で止める）、score＝採点中（Azure の結果待ち）。
   scoreMsg は採点中に出す説明（設定を変えて採点し直しているときなど） */
let recPhase = "", scoreMsg = "", stopRec = null;
// 録音ボタン：聞き取り中は「話し終わった」で止められる。採点中は押せない
function recButtonHTML(id, active, idleLabel) {
  if (active && recPhase === "listen") return `<button class="btn primary rec" id="${id}">■ 話し終わった（採点する）</button>`;
  if (active && recPhase === "score") return `<button class="btn primary scoring" id="${id}" disabled aria-busy="true"><span class="spin" aria-hidden="true"></span>採点中…${scoreMsg ? `<small>（${esc(scoreMsg)}）</small>` : ""}</button>`;
  return `<button class="btn primary" id="${id}" ${recording ? "disabled" : ""}>${MIC}${idleLabel}</button>`;
}
function buildSentenceQueue() {
  const q0 = S.buildQueue(data.sentences, data.cards.sentence, st().newSentLog, st().newSentencesPerDay, "category", "conference", "conversation");
  // 復習待ちが多い日は新しい文を止め、復習は1日の上限まで（v0.32.0）。残りは期限のまま、翌日以降に出す
  const c = S.capNew(q0, data.cards.sentence, S.PAUSE_NEW_SENT_AT);
  const r = S.capReviews(c.queue, data.cards.sentence, st().reviewCapSent ?? S.REVIEW_CAP.sentence, todayLog("revSentLog"));
  const q = r.queue; sHeld = c.held; sDefer = r.deferred;
  // フレーズ帳の新しい表現は、期限の来た復習のすぐ後（ほかの新しい文より先）に出す
  const isNewPhrase = (x) => x.phrase && !data.cards.sentence[x.id];
  const rest = q.filter((x) => !isNewPhrase(x));
  const dueCount = rest.filter((x) => data.cards.sentence[x.id]).length;
  sQueue = [...rest.slice(0, dueCount), ...q.filter(isNewPhrase), ...rest.slice(dueCount)];
  sCur = sQueue.shift() || null; resetBest(); sResult = null; openWord = -1;
}
let tokenCache = null;
async function speechToken() {
  if (tokenCache && Date.now() < tokenCache.expiresAt - 30000) return tokenCache;
  tokenCache = await api("speech-token");
  return tokenCache;
}

function renderShadow() {
  const v = $("view-shadow");
  counts();
  if (!loaded) { v.innerHTML = emptyCard("読み込んでいます", ""); return; }
  if (!data.sentences.length) { v.innerHTML = emptyCard("まだ文がありません", "「設定」の「データ管理」から初期データを取り込んでください。"); return; }
  if (!sCur) { v.innerHTML = emptyCard("今日の文は終わりです", (sDone ? sDone + "文を練習しました。" : "") + (sHeld ? `復習がたまっているので、今日の新しい文（${sHeld}文）はお休みにしました。` : "") + (sDefer ? `残りの復習${sDefer}文は、明日以降に回します。` : "") + "仕上げに「練習」をどうぞ。"); return; }
  const s = sCur, c = data.cards.sentence[s.id];
  if (drill && drill.sid !== s.id) drill = null;
  const rc = recallOf(s);
  if (rc === "ask" || rc === "shown") return renderRecall(v, s, c, rc);
  const hide = st().hideText && !sResult;
  const r = sResult;
  let h = `<article class="card" aria-live="polite">
    <div class="row between"><span class="chip">${c ? "復習" : "新しい文"} · ${esc(s.scene || "")}${rc === "ok" ? " · ✓ 思い出せた" : rc === "ng" ? " · もう一度覚える" : ""}</span>
      <span class="row" style="gap:8px"><span class="note">${c && c.best != null ? "最高 " + c.best + "点" : ""}</span>${s.phrase ? `<button class="fbbtn" data-edit-phrase="${esc(s.id)}" aria-label="このフレーズを直す">✏️ 直す</button>` : ""}<button class="fbbtn" data-fb="sentence" aria-label="この文の内容や評価を報告">👎</button></span></div>
    <p class="sent ${hide ? "hidden" : ""}" id="sent-text">${esc(s.text)}</p>
    ${!hide && S.speakNumbers(s.text) !== s.text ? `<p class="note" style="margin:-6px 0 0">読み方：${esc(S.speakNumbers(s.text))}</p>` : ""}
    ${sShowJa ? `<p class="tr" style="margin:-6px 0 0">${s.ja ? esc(s.ja) : jaPending.has(s.id) ? '<span class="note">訳を作っています…</span>' : '<span class="note">訳がありません</span>'}</p>` : ""}
    <div class="row">
      <button class="btn" data-say="${esc(s.text)}">${SPK}お手本</button>
      <button class="btn" data-say="${esc(s.text)}" data-rate="0.7">${SLOW}ゆっくり</button>
      <button class="btn" data-say="${esc(s.text)}" data-rate="0.5">${SLOW}さらにゆっくり</button>
      ${s.ja || s.phrase ? `<button class="btn" id="toggle-ja">${sShowJa ? "訳を隠す" : "訳を見る"}</button>` : ""}
      ${hide ? `<button class="btn" id="show-text">文を見る</button>` : ""}
    </div>
    ${recording && !drillRec ? "" : mouthHTML()}
    <div class="row" style="gap:12px">${outputSelectHTML("out-sel-shadow")}${gainSelectHTML("gain-sel-shadow")}</div>
    ${recButtonHTML("rec", recording && !drillRec, r ? "もう一度話す" : "話す（録音して評価）")}
    ${recording && !drillRec && recPhase === "listen" ? `<div class="meter" role="img" aria-label="マイクの音量。縦線を超えれば十分です"><i id="mic-level"></i></div>
      <p class="note" id="mic-label" style="margin:-8px 0 0">マイクを準備しています…</p>
      <p class="note" style="margin:0">言い終わったら「■ 話し終わった」を押してください（3秒黙ると自動でも止まります）。</p>` : ""}
    ${drill ? "" : recDiagHTML()}`;
  if (r) {
    const fb = S.pronFeedback(r, st().strictness);
    const MARK = { ok: "✓", mid: "△", ng: "✕", omit: "✕", ins: "" };
    const und = S.understood(r), sg = sentenceGrade(s);
    h += `<div class="verdict ${und ? "ok" : "mid"}" role="status">
        <b>${und ? "✓ 通じた" : "もう少し"}</b>
        <span>${und ? "多少の崩れがあっても、意味は伝わる発音です。" : "聞き取りにくい単語があります。お手本をゆっくり聞いて、もう一度話してみましょう。"}</span>
        ${sg.g !== sg.raw ? `<span>🎓 ${sg.tries}回練習して通じるようになったので、「もう一度」にせず次の復習へ進みます。</span>` : ""}
      </div>
      ${myRecHTML(s.text)}
      <details id="s-detail" class="s-detail" ${sDetail || drill ? "open" : ""}><summary>点数と改善点を見る</summary><div class="s-detail-body">
      <div class="verdict ${fb.verdict.level}">
        <b>${fb.verdict.level === "ok" ? "✓" : fb.verdict.level === "mid" ? "△" : "✕"} ${esc(fb.verdict.en)}（${esc(fb.verdict.ja)}）</b>
        <span>${esc(fb.verdict.msg)}</span>
      </div>
      <div class="scores">
        <div class="sc main"><div class="v">${r.judge}</div><div class="k">判定点</div></div>
        <div class="sc"><div class="v">${r.acc}</div><div class="k">正確さ</div></div>
        <div class="sc"><div class="v">${r.flu}</div><div class="k">流暢さ</div></div>
        <div class="sc"><div class="v">${r.comp}</div><div class="k">完全さ</div></div>
        ${r.pros != null ? `<div class="sc"><div class="v">${r.pros}</div><div class="k">リズム・抑揚</div></div>` : ""}
      </div>
      ${prosodyHTML(r)}
      <div class="pw">${r.words.map((w, i) => { const c = S.wordClass(w, st().strictness); return `<button class="${c}" data-pw="${i}">${MARK[c] ? `<span class="mk" aria-hidden="true">${MARK[c]}</span>` : ""}${esc(w.w)}${w.acc != null && w.err !== "Omission" ? `<small class="note"> ${w.acc}</small>` : ""}</button>`; }).join("")}</div>
      ${fb.hints.length ? `<div class="hints"><p class="note" style="margin:0">改善点</p><ol>${fb.hints.map((t) => `<li>
          <div>${t.kind === "phoneme" ? `<span class="ipa">/${esc(t.ph)}/</span> ` : ""}${t.words.length ? t.words.map((x) => `<b class="w">${esc(x)}</b>`).join("・") : ""}${t.kind === "phoneme" ? `<span class="note">（${t.score}点）</span>` : t.kind === "omit" ? `<span class="note">（言い落とし）</span>` : t.kind === "fluency" ? `<b>流暢さ</b><span class="note">（${r.flu}点）</span>` : ""}</div>
          <div>${esc(t.tip)}</div>
          ${t.kind === "phoneme" ? guideHTML(t.guide, { ph: t.ph, open: false }) : ""}
          ${t.words[0] ? `<div class="row" style="margin-top:4px">${t.words.slice(0, 2).map((x) => `<button class="btn sm" data-say="${esc(x)}" data-rate="0.6">${SLOW}${esc(x)}</button>`).join("")}${t.kind === "phoneme" || t.kind === "word" ? `<button class="btn sm" data-drill="${esc(t.words[0])}" ${recording ? "disabled" : ""}>${MIC}${esc(t.words[0])} を録音して練習</button>` : ""}</div>` : ""}
        </li>`).join("")}</ol></div>` : ""}
      <p class="note" style="margin:0">Azure の総合点 ${r.pron}点${r.judge < r.pron ? ` から、崩れた単語の分を減点しています（採点：${esc((S.STRICTNESS[st().strictness]?.label || "").replace(/（.*）/, ""))}）` : ""}${r.ngCount && r.judge >= 90 && st().strictness !== "standard" ? `。「要練習」の単語が${r.ngCount}語あるので、「覚えた」にはなりません` : ""}</p>
      <div class="legend"><span><i style="background:var(--good)"></i>✓ 良い</span><span><i style="background:var(--hard)"></i>△ あと少し</span><span><i style="background:var(--again)"></i>✕ 要練習</span><span>取り消し線＝言い落とし</span></div>
      ${drill ? drillHTML() : openWord >= 0 && r.words[openWord] ? `<div><p class="note" style="margin:0 0 4px">「${esc(r.words[openWord].w)}」の音ごとの点数${r.words[openWord].acc != null ? `（単語 ${r.words[openWord].acc}点）` : ""}</p>
        <div class="phon">${r.words[openWord].ph.map(([p, a, heard]) => `<span style="border-color:${a < 60 ? "var(--again)" : a < 80 ? "var(--hard)" : "var(--good)"}">${esc(p)}${heard && a < 80 ? `→${esc(heard)}` : ""} ${a}</span>`).join("") || '<span class="note">音素データなし</span>'}</div>
        ${weakSoundsHTML(r.words[openWord])}
        <div class="row" style="margin-top:6px"><button class="btn" data-say="${esc(r.words[openWord].w)}" data-rate="0.6">${SLOW}この単語をゆっくり</button>${r.words[openWord].err !== "Insertion" ? `<button class="btn" data-drill="${esc(r.words[openWord].w)}" ${recording ? "disabled" : ""}>${MIC}この単語を練習</button>` : ""}</div></div>` : `<p class="note" style="margin:0">単語をタップすると、音ごとの点数が見られます。</p>`}
      ${r.recognized ? `<p class="note" style="margin:0">聞き取られた文：${esc(r.recognized)}</p>` : ""}
      </div></details>
      <button class="btn primary" id="next-sent">次の文へ${sDetail ? `（今回の最高 ${sBest}点で記録）` : ""}</button>`;
  } else {
    h += `<p class="note" style="margin:0">お手本を聞いて、すぐ後に同じリズムで話してみましょう。1文30秒以内です。</p>`;
  }
  h += `</article>`;
  v.innerHTML = h;
  if ($("toggle-ja")) $("toggle-ja").onclick = () => { sShowJa = !sShowJa; if (sShowJa) ensureJa(s); renderShadow(); };
  if ($("show-text")) $("show-text").onclick = () => { $("sent-text").classList.remove("hidden"); $("show-text").remove(); };
  $("rec").onclick = () => (recording ? stopRec && stopRec() : startAssessment());
  bindOutputSelect("out-sel-shadow", renderShadow);
  bindGainSelect("gain-sel-shadow", renderShadow);
  if ($("next-sent")) $("next-sent").onclick = nextSentence;
  if ($("s-detail")) $("s-detail").querySelector("summary").onclick = (e) => { e.preventDefault(); if (recording) return; sDetail = !$("s-detail").open; if (!sDetail) drill = null; renderShadow(); };
  if ($("drill-rec")) $("drill-rec").onclick = () => (drillRec ? stopRec && stopRec() : drillRecord());
  if ($("drill-close")) $("drill-close").onclick = () => { drill = null; renderShadow(); };
  if ($("rec-play")) $("rec-play").onclick = playRecDiag;
  bindMyRec(s.text);
}

/* 抑揚（Prosody）の結果。設定でオンにして、Azure が点を返したときだけ出す（判定点には入れない） */
function prosodyHTML(r) {
  const p = S.prosodyNotes(r);
  if (!p) return "";
  // 文の中に区切りの目印を入れて1行で見せる（⌒＝止まっている、／＝少し間を置く）
  const line = (p.nExtra || p.nMissing) ? p.marks.map((m) =>
    (m.bk === "u" ? `<span class="pb pb-u" title="ここで止まっています">⌒</span>` : m.bk === "m" ? `<span class="pb pb-m" title="ここで少し間を置く">／</span>` : "") + esc(m.w)).join(" ") : "";
  const legend = [p.nExtra ? "⌒＝ここで止まっている（つなげて言う）" : "", p.nMissing ? "／＝ここで少し間を置く" : ""].filter(Boolean).join("　");
  return `<div class="hints" role="note"><p class="note" style="margin:0">リズム・抑揚（${p.score}点、判定点には入れていません）</p>
    ${line ? `<p class="pline" style="margin:4px 0 0">${line}</p><p class="note" style="margin:0">${legend}</p>` : ""}
    ${p.tips.length ? `<ul>${p.tips.map((t) => `<li>${esc(t)}</li>`).join("")}</ul>` : `<p class="note" style="margin:4px 0 0">区切り・抑揚の指摘はありません。</p>`}
  </div>`;
}

/* 音の口の形（唇・舌・声）。発音記号だけでは分かりにくいので、近い日本語の音と口の動きで示す。
   g：S.guideFor の結果、fix：聞こえた音に応じた直し方、heard：聞こえた音。open=false なら折りたたむ */
function guideHTML(g, { fix = "", heard = "", ph = "", open = true } = {}) {
  if (!g) return "";
  const line = (icon, k, v) => (v && v !== "関係なし" ? `<div class="gl"><span class="gk">${icon} ${k}</span><span>${esc(v)}</span></div>` : "");
  const body = `${fix ? `<div class="gfix">🔧 ${heard ? `/${esc(heard)}/ に聞こえたときの直し方：` : ""}${esc(fix)}</div>` : ""}
    ${mouthMotionHTML(ph)}
    ${line("👄", "唇", g.lips)}${line("👅", "舌", g.tongue)}${line("🔊", "声・息", g.voice)}
    ${g.ng ? `<div class="gl"><span class="gk">⚠️ 注意</span><span>${esc(g.ng)}</span></div>` : ""}
    ${g.ex && g.ex.length ? `<div class="row gex"><span class="note">同じ音の単語：</span>${g.ex.map((x) => `<button class="btn sm" data-say="${esc(x)}" data-rate="0.6">${SLOW}${esc(x)}</button>`).join("")}</div>` : ""}`;
  const head = `<span class="gkana">カナの目安：${esc(g.kana)}</span>`;
  return open
    ? `<div class="guide">${head}${body}</div>`
    : `<details class="guide"><summary>${ph ? `/${esc(ph)}/ ` : "この音"}の口と舌の動きを見る</summary>${body}</details>`;
}

/* ---------- 単語の発音練習：シャドーイングでつまずいた単語を、文の中の短いまとまりで言って、その単語だけを評価する ----------
   お手本が1語だけだと、発音評価が聞き取れないことがある（2026-11-10、発音評価なしなら認識できる録音でも失敗）。
   そこで前後の語ごと（2〜4語）言ってもらい、採点はその単語だけにする。合格は、その単語が採点の厳しさで「良い」になったとき。
   話された音の候補（nBestPhonemeCount）から、どの音に聞こえたかも示す。単語の記録は発音の記録（attempts）には入れない */
function startDrill(word) {
  const w = String(word || "").replace(/[^A-Za-z0-9'\-:.]/g, "").replace(/^[.:]+|[.:]+$/g, "");
  if (!w || !sCur || recording) return;
  drill = { sid: sCur.id, w, chunk: S.drillChunk(S.speakNumbers(sCur.text), w), res: null, tries: 0, passes: 0, msg: "" };
  renderShadow();
  // 改善点のボタンから開いたときは、練習の枠が画面の下にあるので見える位置まで動かす
  const box = document.querySelector("#view-shadow .drill");
  if (box) box.scrollIntoView({ behavior: "smooth", block: "start" });
}
async function drillRecord() {
  if (!drill || recording) return;
  const d = drill;
  d.msg = "";
  drillRec = true;
  let r = null;
  try {
    r = await assessOnce(d.chunk, { nbestPhonemes: 5 });
    if (drill === d) {
      if (r) {
        d.res = S.wordDrill(r, d.w, st().strictness);
        d.tries++;
        if (d.res && d.res.pass) d.passes++;
        else if (!d.res) d.msg = `「${d.w}」を聞き取れませんでした。お手本を聞いてから、まとまりごと言ってみてください。`;
      } else {
        // 失敗の理由は画面上部のバナーにも出るが、下までスクロールしていると見えないので枠の中にも出す
        const b = $("banner");
        d.msg = (b && !b.hidden && b.textContent) || "評価できませんでした。もう一度試してください。";
      }
    }
  } catch (e) {
    if (drill === d) d.msg = "評価できませんでした（" + (e && e.message ? e.message : e) + "）。ページを開き直してもう一度試してください。";
  } finally {
    drillRec = false;
    renderShadow();
  }
}
// まとまりの中の練習する単語を太字にする
function chunkHTML(chunk, w) {
  const t = String(w).toLowerCase().replace(/[^a-z0-9']/g, "");
  let done = false;
  return String(chunk).split(/\s+/).map((x) => {
    if (!done && x.toLowerCase().replace(/[^a-z0-9']/g, "") === t) { done = true; return `<b><u>${esc(x)}</u></b>`; }
    return esc(x);
  }).join(" ");
}
// シャドーイングの結果：開いている単語で点を下げている音（最大2つ）と、何に聞こえたか・直し方（v0.30.0）
function weakSoundsHTML(w) {
  const weak = S.wordWeak(w, st().strictness);
  if (!weak.length) return `<p class="note" style="margin:4px 0 0">この単語の音は、どれも「良い」の基準を超えています。</p>`;
  return `<p class="note" style="margin:6px 0 4px">点を下げている音${weak[0].heard ? "（→の右は、実際にそう聞こえた音）" : ""}</p>
    <ol style="margin:0;padding-left:20px;display:flex;flex-direction:column;gap:10px">${weak.map((t) => `<li><span class="ipa">/${esc(t.ph)}/</span><span class="note">（${t.score}点）</span>${t.heard ? ` <span class="note">/${esc(t.ph)}/ が /${esc(t.heard)}/ に近く聞こえました</span>` : ""}<div>${esc(t.tip)}</div>${guideHTML(t.guide, { fix: t.fix, heard: t.heard, ph: t.ph, open: false })}</li>`).join("")}</ol>`;
}
function drillHTML() {
  const d = drill, x = d.res;
  const col = (a) => (a < 60 ? "var(--again)" : a < 80 ? "var(--hard)" : "var(--good)");
  let h = `<div class="drill">
    <div class="row between"><b>🎯 単語の練習：<span class="w">${esc(d.w)}</span></b><span class="note">${d.tries ? `${d.tries}回中 ${d.passes}回合格` : ""}</span></div>
    <p class="sent" style="margin:0">${chunkHTML(d.chunk, d.w)}</p>
    <p class="note" style="margin:0">前後の語といっしょに言ってください。採点は「${esc(d.w)}」だけです。</p>
    <div class="row">
      <button class="btn sm" data-say="${esc(d.chunk)}">${SPK}お手本</button>
      <button class="btn sm" data-say="${esc(d.chunk)}" data-rate="0.6">${SLOW}ゆっくり</button>
      <button class="btn sm" data-say="${esc(d.w)}" data-rate="0.6">${SLOW}単語だけゆっくり</button>
    </div>
    ${recButtonHTML("drill-rec", drillRec, d.tries ? "もう一度言う（録音して評価）" : "まとまりで言う（録音して評価）")}
    ${drillRec && recPhase === "listen" ? `<div class="meter" role="img" aria-label="マイクの音量。縦線を超えれば十分です"><i id="mic-level"></i></div>
      <p class="note" id="mic-label" style="margin:-4px 0 0">マイクを準備しています…</p>` : ""}
    ${d.msg ? `<p class="note" role="alert" style="margin:0;color:var(--again)">${esc(d.msg)}</p>` : ""}
    ${recDiagHTML()}`;
  if (x) {
    h += `<div class="verdict ${x.pass ? "ok" : x.level === "mid" ? "mid" : "ng"}" role="status"><b>${x.pass ? "✓ 合格" : x.level === "mid" ? "△ あと少し" : "✕ 要練習"}（${x.acc ?? 0}点）</b>
        <span>${x.pass ? "文に戻って、もう一度通して話してみましょう。" : "下の音を意識して、お手本の「ゆっくり」をまねしてから言い直しましょう。"}</span></div>
      <div class="phon">${x.ph.map(([p, a, heard]) => `<span style="border-color:${col(a)}">${esc(p)}${heard && a < 80 ? `→${esc(heard)}` : ""} ${a}</span>`).join("") || '<span class="note">音素データなし</span>'}</div>
      ${x.weak.length ? `<ol style="margin:0;padding-left:20px;display:flex;flex-direction:column;gap:10px">${x.weak.map((t) => `<li><span class="ipa">/${esc(t.ph)}/</span><span class="note">（${t.score}点）</span>${t.heard ? ` <span class="note">/${esc(t.ph)}/ が /${esc(t.heard)}/ に近く聞こえました</span>` : ""}<div>${esc(t.tip)}</div>${guideHTML(t.guide, { fix: t.fix, heard: t.heard, ph: t.ph })}</li>`).join("")}</ol>` : ""}`;
  }
  h += `<div class="row">${x && x.pass ? `<button class="btn primary" id="drill-close" style="width:auto;flex:1">文に戻る</button>` : `<button class="btn" id="drill-close">文に戻る</button>`}</div>
    <p class="note" style="margin:0">→の右は、実際にそう聞こえた音です。単語の練習は復習の予定や発音の記録には入りません。</p>
  </div>`;
  return h;
}

/* フレーズ帳：思い出す → 答え合わせ → 自己判定 */
function renderRecall(v, s, c, rc) {
  if (!s.ja && !s.before) ensureJa(s); // 手がかり（訳）が無いと思い出す練習にならないので、1回だけ訳を作る
  const words = s.text.split(/\s+/);
  v.innerHTML = `<article class="card recall" aria-live="polite">
    <div class="row between"><span class="chip">📒 フレーズ帳 · ${c ? "復習" : "新しい表現"} · ${esc(s.scene || "")}</span><span class="note">${c && c.best != null ? "最高 " + c.best + "点" : ""}</span></div>
    <p class="note" style="margin:0">${s.before ? "もっと自然に言うと？ 英語で声に出してみましょう" : "英語で何と言う？ 声に出してみましょう"}</p>
    ${s.before ? `<p class="cue"><span class="note">直す前：</span>${esc(s.before)}</p>` : ""}
    ${s.ja ? `<p class="cue">${esc(s.ja)}</p>` : ""}
    ${!s.before && !s.ja ? `<p class="cue">${jaPending.has(s.id) ? '<span class="note">訳を作っています…</span>' : `（場面：${esc(s.scene || "")}）`}</p>` : ""}
    ${rc === "ask"
      ? `${sRecall.hint && sRecall.id === s.id ? `<p class="note" style="margin:0">ヒント：${esc(words.slice(0, 2).join(" "))} …（${words.length}語）</p>` : ""}
        <div class="row">${sRecall.hint && sRecall.id === s.id ? "" : `<button class="btn" id="rc-hint">ヒント</button>`}<button class="btn primary" id="rc-show" style="width:auto;flex:1">答えを見る</button></div>`
      : `<p class="sent">${esc(s.text)}</p>
        <div class="row"><button class="btn" data-say="${esc(s.text)}">${SPK}もう一度聞く</button><button class="btn" data-say="${esc(s.text)}" data-rate="0.7">${SLOW}ゆっくり</button><button class="btn" data-say="${esc(s.text)}" data-rate="0.5">${SLOW}さらにゆっくり</button></div>
        <p class="note" style="margin:0">言えましたか？（このあとシャドーイングで仕上げます）</p>
        <div class="row"><button class="btn" id="rc-ok" style="width:auto;flex:1">✓ 言えた</button><button class="btn" id="rc-ng" style="width:auto;flex:1">✗ 言えなかった</button></div>`}
  </article>`;
  if ($("rc-hint")) $("rc-hint").onclick = () => { sRecall = { id: s.id, state: "ask", hint: true }; renderShadow(); };
  if ($("rc-show")) $("rc-show").onclick = () => { sRecall = { id: s.id, state: "shown" }; renderShadow(); say(s.text, 0.9); };
  if ($("rc-ok")) $("rc-ok").onclick = () => { sRecall = { id: s.id, state: "ok" }; renderShadow(); };
  if ($("rc-ng")) $("rc-ng").onclick = () => { sRecall = { id: s.id, state: "ng" }; renderShadow(); };
}

/* 録音はアプリ側で行い、16kHz・16bit・モノラルの PCM にして SDK の push stream に流す。
   SDK 既定のマイク入力は、トークン取得の後（タップの外）に 16kHz の AudioContext を新しく作るため、
   iPhone では無音のまま「聞き取れませんでした」になることがある。
   こちらはタップの中で起こした AudioContext を使い、トークン取得より先に録音を始める（話し始めも切れない） */
/* ---------- マイクの感度と音量メーター ---------- */
const GAIN_KEY = "et-micgain";        // 端末ごとに違うので、端末に保存（PCとスマホで共有しない）
const MIC_GAINS = [[1, "標準"], [2, "高め（×2）"], [4, "最大（×4）"]];
const micGain = () => { try { const g = +localStorage.getItem(GAIN_KEY); return MIC_GAINS.some(([v]) => v === g) ? g : 1; } catch (e) { return 1; } };
const OK_DB = -38, QUIET_DB = -50;    // 声として十分な目安／ほぼ無音
const dbToPct = (db) => Math.max(0, Math.min(100, ((db + 60) / 60) * 100));
function gainSelectHTML(id) {
  return `<label class="note" for="${id}" style="display:flex;gap:6px;align-items:center">マイクの感度
    <select id="${id}">${MIC_GAINS.map(([v, l]) => `<option value="${v}" ${v === micGain() ? "selected" : ""}>${l}</option>`).join("")}</select></label>`;
}
function bindGainSelect(id, rerender) {
  const el = $(id); if (!el) return;
  el.onchange = (e) => { try { localStorage.setItem(GAIN_KEY, e.target.value); } catch (er) {} rerender(); };
}
function updateMeter(db) {
  const bar = $("mic-level"), label = $("mic-label"); if (!bar) return;
  bar.style.width = dbToPct(db).toFixed(0) + "%";
  bar.className = db >= OK_DB ? "ok" : db >= QUIET_DB ? "low" : "";
  if (label) label.textContent = db >= OK_DB ? "聞こえています" : db >= QUIET_DB ? "声が小さめです。マイクに近づくか、感度を上げてください" : "聞こえていません。話してみてください";
}

async function openMic(onPcm, onLevel, keepSec = 40) {
  setAudioSession("play-and-record");
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: { channelCount: 1, echoCancellation: false, noiseSuppression: false, autoGainControl: true }, video: false,
  });
  // 別のアプリから戻った後などは resume() が終わらないことがあるので、待つのは 1.5 秒まで
  if (audioCtx.state !== "running") { try { await Promise.race([audioCtx.resume(), sleep(1500)]); } catch (e) {} }
  const ctx = audioCtx;
  const srcNode = ctx.createMediaStreamSource(stream);
  const proc = ctx.createScriptProcessor(4096, 1, 1);
  const mute = ctx.createGain(); mute.gain.value = 0; // 処理を動かすために出力へつなぐが、音は出さない
  const ratio = ctx.sampleRate / 16000;
  let carry = 0;
  const gain = micGain();
  const track = stream.getAudioTracks()[0];
  let trackRate = null; try { trackRate = (track && track.getSettings().sampleRate) || null; } catch (e) {}
  // 診断用：送った音声（16kHz）と、実際にかかった時間・サンプリング周波数を記録する
  const mic = { peak: 0, maxDb: -Infinity, close: null, pcm: [], samples: 0, firstAt: 0, lastAt: 0, ctxRate: ctx.sampleRate, trackRate, ctxState: ctx.state };
  let gotFrame = null; const firstFrame = new Promise((r) => (gotFrame = r));
  proc.onaudioprocess = (ev) => {
    const now = performance.now();
    if (!mic.firstAt) { mic.firstAt = now; gotFrame(); }
    mic.lastAt = now;
    const x = ev.inputBuffer.getChannelData(0);
    // carry = この区間で次に作るサンプルの開始位置（0以上）
    const n = Math.ceil((x.length - carry) / ratio);
    if (n <= 0) { carry -= x.length; return; }
    const out = new Int16Array(n);
    let sq = 0;
    for (let i = 0; i < n; i++) {
      // 区間の平均で 16kHz に間引く（簡易ローパス）
      const a = Math.floor(carry + i * ratio), b = Math.min(x.length, Math.floor(carry + (i + 1) * ratio));
      let sum = 0; for (let j = a; j < b; j++) sum += x[j];
      const v = Math.max(-1, Math.min(1, (b > a ? sum / (b - a) : x[a] || 0) * gain)); // 感度を掛けて、はみ出しは切る
      const abs = Math.abs(v); if (abs > mic.peak) mic.peak = abs;
      sq += v * v;
      out[i] = Math.max(-32768, Math.min(32767, Math.round(v * 32767)));
    }
    carry = carry + n * ratio - x.length;
    if (mic.samples < 16000 * keepSec) mic.pcm.push(out); // 既定 40 秒分まで（再生・再認識の診断用。端末のメモリだけに置く。持ちネタは 90 秒）
    mic.samples += n;
    onPcm(out.buffer);
    const db = 20 * Math.log10(Math.max(Math.sqrt(sq / n), 1e-6)); // 区間の平均音量（dBFS）
    if (db > mic.maxDb) mic.maxDb = db;
    if (onLevel) onLevel(db);
  };
  srcNode.connect(proc); proc.connect(mute); mute.connect(ctx.destination);
  mic.close = () => {
    proc.onaudioprocess = null;
    try { srcNode.disconnect(); proc.disconnect(); mute.disconnect(); } catch (e) {}
    stream.getTracks().forEach((t) => t.stop());
  };
  // マイクの音が処理に届き始めるまで最大 3 秒待つ。届かなければ AudioContext が止まっているので、捨てて作り直してもらう
  const ok = await Promise.race([firstFrame.then(() => true), sleep(3000).then(() => false)]);
  if (!ok) {
    mic.close();
    try { audioCtx && audioCtx.close(); } catch (e) {}
    audioCtx = null;
    throw new Error("mic_stall");
  }
  return mic;
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const MIC_STALL_MSG = "マイクが動き出しませんでした（別のアプリから戻った直後に起きることがあります）。もう一度ボタンを押してください。続くときはページを開き直してください。";

/* ---------- 録音の診断：聞き取れなかったときに、原因の手がかりを集める ----------
   ・Azure が返した「聞き取れなかった理由」
   ・送った音声の長さと、実際にかかった時間（大きくずれていれば、サンプリング周波数の食い違い）
   ・同じ音声を発音評価なしで認識し直した結果（発音評価だけが原因かどうかの切り分け。失敗したときだけ、数秒分の音声認識を使う） */
let recDiag = null; // { why, plain, sentSec, wallSec, ctxRate, trackRate, pcm, ref, at }
function micStats(mic) {
  const chunk = mic.ctxRate ? 4096 / mic.ctxRate : 0; // 最後の区間の長さ
  return {
    sentSec: +(mic.samples / 16000).toFixed(2),
    wallSec: mic.firstAt ? +((mic.lastAt - mic.firstAt) / 1000 + chunk).toFixed(2) : 0,
    ctxRate: mic.ctxRate, trackRate: mic.trackRate, ctxState: mic.ctxState,
    prof: S.audioProfile(mic.pcm), gain: micGain(),
  };
}
function profText(p, gain) {
  if (!p) return "音声の中身：なし";
  return `雑音 ${p.noiseDb}dB・声 ${p.speechDb}dB（差 ${p.snr}dB）、声 ${p.voicedSec}秒・前の無音 ${p.leadSec}秒・後ろ ${p.tailSec}秒、音割れ ${p.clipPct}%、感度×${gain}`;
}
function noMatchWhy(SDK, result) {
  try {
    const r = SDK.NoMatchDetails.fromResult(result).reason;
    if (r === SDK.NoMatchReason.InitialSilenceTimeout) return "無音と判定";
    if (r === SDK.NoMatchReason.InitialBabbleTimeout) return "雑音と判定";
    return "音はあるが言葉として認識できず";
  } catch (e) { return "不明"; }
}
// 録音済みの音声（16kHz）を、もう一度認識に通す。pa を渡せば発音評価つき
async function recognizePcm(SDK, tk, pcm, pa) {
  let rec = null;
  try {
    const p = SDK.AudioInputStream.createPushStream(SDK.AudioStreamFormat.getWaveFormatPCM(16000, 16, 1));
    for (const c of pcm) p.write(c.buffer.slice(0));
    p.close();
    const cfg = SDK.SpeechConfig.fromAuthorizationToken(tk.token, tk.region);
    cfg.speechRecognitionLanguage = "en-US";
    rec = new SDK.SpeechRecognizer(cfg, SDK.AudioConfig.fromStreamInput(p));
    if (pa) pa.applyTo(rec);
    return await new Promise((resolve, reject) => rec.recognizeOnceAsync(resolve, reject));
  } finally {
    try { rec && rec.close(); } catch (e) {}
  }
}
// 録音済みの音声を、連続認識で発音評価する（recognizeOnce と別の経路。診断用の別設定の1つ）
async function recognizePcmContinuous(SDK, tk, pcm, pa) {
  let rec = null;
  try {
    const p = SDK.AudioInputStream.createPushStream(SDK.AudioStreamFormat.getWaveFormatPCM(16000, 16, 1));
    for (const c of pcm) p.write(c.buffer.slice(0));
    p.close();
    const cfg = SDK.SpeechConfig.fromAuthorizationToken(tk.token, tk.region);
    cfg.speechRecognitionLanguage = "en-US";
    rec = new SDK.SpeechRecognizer(cfg, SDK.AudioConfig.fromStreamInput(p));
    pa.applyTo(rec);
    const got = [];
    await new Promise((resolve) => {
      const t = setTimeout(resolve, 40000);
      rec.recognized = (_, e) => { if (e.result.reason === SDK.ResultReason.RecognizedSpeech) got.push(e.result); };
      rec.sessionStopped = () => { clearTimeout(t); resolve(); };
      rec.canceled = () => { clearTimeout(t); resolve(); };
      rec.startContinuousRecognitionAsync(() => {}, () => { clearTimeout(t); resolve(); });
    });
    try { await new Promise((r) => rec.stopContinuousRecognitionAsync(r, r)); } catch (e) {}
    // 区切られて複数になったときは、単語の多いものを使う
    const parsed = got.map((r) => S.parsePron(JSON.parse(r.properties.getProperty(SDK.PropertyId.SpeechServiceResponse_JsonResult)))).filter(Boolean);
    return parsed.sort((a, b) => b.words.length - a.words.length)[0] || null;
  } finally {
    try { rec && rec.close(); } catch (e) {}
  }
}
/* 発音評価が「聞き取れず」になったとき、同じ録音を設定を変えて評価し直す（2026-11-10：
   発音評価なしなら認識できる録音が、発音評価つきだと聞き取れずになる。お手本と話した内容が一致していても起きる）。
   どの設定で評価できたかを記録し、最初に評価できた結果を使う。失敗したときだけ、録音の長さ×最大3回分の音声認識を使う */
async function retryVariants(SDK, tk, pcm, refText, nbest, onStep) {
  const G = SDK.PronunciationAssessmentGranularity, H = SDK.PronunciationAssessmentGradingSystem.HundredMark;
  const mk = (gran, miscue) => { const pa = new SDK.PronunciationAssessmentConfig(refText, H, gran, miscue); pa.phonemeAlphabet = "IPA"; if (nbest && gran === G.Phoneme) pa.nbestPhonemeCount = nbest; return pa; };
  const variants = [
    ["言い間違い判定なし", () => recognizePcm(SDK, tk, pcm, mk(G.Phoneme, false))],
    ["単語単位", () => recognizePcm(SDK, tk, pcm, mk(G.Word, true))],
    ["連続認識", () => recognizePcmContinuous(SDK, tk, pcm, mk(G.Phoneme, true))],
  ];
  const log = [];
  let out = null, via = "";
  for (const [i, [name, run]] of variants.entries()) {
    if (out) break; // 評価できたらそこで終わり（全部試すと、その分だけ待ち時間が延びる）
    if (onStep) onStep(`別の設定で採点し直し中 ${i + 1}/${variants.length}`);
    try {
      const r = await run();
      let parsed = null;
      if (r && r.words) parsed = r; // 連続認識は parsePron 済み
      else if (r && r.reason === SDK.ResultReason.RecognizedSpeech) parsed = S.parsePron(JSON.parse(r.properties.getProperty(SDK.PropertyId.SpeechServiceResponse_JsonResult)));
      if (parsed) { log.push(name + "：成功"); if (!out) { out = parsed; via = name; } }
      else log.push(name + "：" + (r && r.reason === SDK.ResultReason.NoMatch ? "聞き取れず" : r ? "失敗" : "結果なし"));
    } catch (e) { log.push(name + "：エラー"); }
  }
  return { out, via, log: log.join("、") };
}
function paConfig(SDK, refText, nbest, prosody) {
  // nBestPhonemeCount（話された音の候補）は基本料金の範囲。
  // 抑揚（Prosody）は追加料金の機能なので、設定タブでオンにしたときだけ、シャドーイングの文で使う（v0.27.0、初期設定はオフ）
  const pa = new SDK.PronunciationAssessmentConfig(refText, SDK.PronunciationAssessmentGradingSystem.HundredMark, SDK.PronunciationAssessmentGranularity.Phoneme, true);
  pa.phonemeAlphabet = "IPA";
  if (nbest) pa.nbestPhonemeCount = nbest; // SDK 1.20 以降のプロパティ
  if (prosody) pa.enableProsodyAssessment = true; // SDK 1.35 以降。JS ではプロパティ（setter）
  return pa;
}
// 送った音声を、発音評価なしでもう一度認識する（診断用）
async function plainRecognize(SDK, tk, pcm) {
  try {
    const r = await recognizePcm(SDK, tk, pcm, null);
    if (r.reason === SDK.ResultReason.RecognizedSpeech) return (r.text || "").trim() || "（空）";
    if (r.reason === SDK.ResultReason.NoMatch) return "聞き取れず（" + noMatchWhy(SDK, r) + "）";
    const d = SDK.CancellationDetails.fromResult(r);
    return "エラー（" + (d.errorDetails || d.reason) + "）";
  } catch (e) {
    return "エラー（" + (e && e.message ? e.message : e) + "）";
  }
}
function recDiagText(d) {
  if (!d) return "";
  const rate = d.trackRate && d.trackRate !== d.ctxRate ? `処理 ${d.ctxRate}Hz／マイク ${d.trackRate}Hz` : `${d.ctxRate}Hz`;
  return `理由：${d.why}／送った音声 ${d.sentSec}秒・実際 ${d.wallSec}秒（${rate}）／${profText(d.prof, d.gain)}／発音評価なしでの認識：${d.plain || "未実施"}${d.variants ? "／設定を変えた再評価：" + d.variants : ""}／お手本：${d.ref}`;
}
// 送った 16kHz の音声を、端末の再生用の周波数に直して鳴らす。鳴らした長さ（秒）を返す。
// gain：音量の倍率。onEnd：最後まで鳴り終わったときだけ呼ぶ（途中で止めたときは呼ばない）
function playPcm(chunks, { gain = 1, onEnd = null } = {}) {
  if (!chunks || !chunks.length) return 0;
  unlockAudio(); if (!audioCtx) return 0;
  const n = chunks.reduce((s, c) => s + c.length, 0);
  const rate = audioCtx.sampleRate, m = Math.floor((n * rate) / 16000);
  const src = new Float32Array(n); let o = 0;
  for (const c of chunks) { for (let i = 0; i < c.length; i++) src[o + i] = Math.max(-1, Math.min(1, (c[i] / 32768) * gain)); o += c.length; }
  const buf = audioCtx.createBuffer(1, m, rate), ch = buf.getChannelData(0);
  for (let i = 0; i < m; i++) { const t = (i * 16000) / rate, a = Math.floor(t), f = t - a; ch[i] = (src[a] || 0) * (1 - f) + (src[a + 1] || 0) * f; }
  playBuffer(buf);
  const node = playing;
  if (onEnd && node) node.onended = () => { if (playing === node) onEnd(); };
  return n / 16000;
}
function playRecDiag() { if (recDiag) playPcm(recDiag.pcm); }

/* ---------- 自分の録音を聞き返す（v0.22.0） ----------
   直近の録音を端末のメモリにだけ置く（Azure には保存しない）。前後の無音は切る。
   小さい録音は、聞き返すときだけ音量を上げる（採点に送る音は変えない。v0.43.1）。
   聞き比べ：自分の録音 → 少し間をあけて → お手本 の順に鳴らす */
let myRec = null;      // シャドーイングの直近の録音 { key: お手本の文, pcm: Int16Array }
let lastHeard = null;  // 会話などで直近に文字にした録音（Int16Array）
const keepPcm = (mic) => (mic && mic.peak >= 0.01 && mic.pcm.length ? S.trimSilence(mic.pcm) : null);
function playMine(pcm, thenSay) {
  if (!pcm) return;
  stopAudio();
  // お手本は、録音が実際に鳴り終わってから。長さから計った時刻だと、音の出始めが遅れたときに録音の終わりが切れる
  const next = () => { compareTimer = setTimeout(() => { compareTimer = null; say(thenSay, 0.9); }, 600); };
  playPcm([pcm], { gain: S.playGain(pcm), onEnd: thenSay ? next : null });
}
const myRecHTML = (key) => (myRec && myRec.key === key && !recording
  ? `<div class="row"><button class="btn" id="my-play">🎧 自分の声を聞く</button><button class="btn" id="my-compare">🎧→${SPK} 聞き比べ（自分→お手本）</button></div>`
  : "");
function bindMyRec(key) {
  if ($("my-play")) $("my-play").onclick = () => myRec && myRec.key === key && playMine(myRec.pcm);
  if ($("my-compare")) $("my-compare").onclick = () => myRec && myRec.key === key && playMine(myRec.pcm, key);
}
function recDiagHTML() {
  if (!recDiag || recording) return "";
  return `<div class="hintbox" role="note">
    <div class="row between"><b class="note">🔍 聞き取れなかったときの診断</b><button class="btn sm" id="rec-play">${SPK}今の録音を聞く</button></div>
    <p class="note" style="margin:4px 0 0;word-break:break-all">${esc(recDiagText(recDiag))}</p></div>`;
}
// 録音中にほかのアプリへ切り替えたら録音を打ち切る（戻ったときに固まらないように）
let abortRec = null;

/* 録音して発音評価を1回行い、parsePron の結果を返す（聞き取れない・エラーのときはバナーを出して null）。
   シャドーイング（文）と単語の発音練習で共用。recording の切り替えと再描画もここで行う */
async function assessOnce(refText, opts = {}) {
  if (recording) return null;
  const SDK = window.SpeechSDK;
  if (!SDK) { showBanner("音声評価の部品を読み込めていません。ページを開き直してください。"); return null; }
  stopAudio();
  unlockAudio(); // タップの中で AudioContext を起こす（iPhone はタップの外では動き出さない）
  if (!audioCtx) { showBanner("このブラウザでは録音できません。"); return null; }
  recording = true; recPhase = "listen"; scoreMsg = ""; recDiag = null; renderShadow(); showBanner("");
  let recognizer = null, mic = null, push = null, timer = null, out = null, stopped = false;
  // 録音を止めて採点に移る（「話し終わった」ボタン、自動の区切り、35秒の上限のどれでも）。
  // 入力を閉じると、Azure は無音を待たずにその時点までの音声で結果を返す
  const toScore = (msg) => {
    if (stopped) return; stopped = true;
    try { mic && mic.close(); } catch (e) {}
    try { push && push.close(); } catch (e) {}
    recPhase = "score"; scoreMsg = msg || ""; renderShadow();
  };
  const step = (msg) => { scoreMsg = msg; renderShadow(); };
  stopRec = () => toScore();
  try {
    push = SDK.AudioInputStream.createPushStream(SDK.AudioStreamFormat.getWaveFormatPCM(16000, 16, 1));
    mic = await openMic((buf) => { try { push.write(buf); } catch (e) {} }, updateMeter);
    abortRec = () => { try { mic.close(); push.close(); } catch (e) {} };
    if (stopped) { try { mic.close(); } catch (e) {} } // マイクの準備中に止めた
    const tk = await speechToken();
    const cfg = SDK.SpeechConfig.fromAuthorizationToken(tk.token, tk.region);
    cfg.speechRecognitionLanguage = "en-US";
    // 文の途中の息継ぎで切れないよう、区切りの無音を 3 秒に（既定は約 0.5 秒、設定できる範囲は 100〜5000 ミリ秒）。
    // 普段は「話し終わった」ボタンで入力を閉じるので、この 3 秒を待つことはない
    cfg.setProperty(SDK.PropertyId.Speech_SegmentationSilenceTimeoutMs, "3000");
    const audio = SDK.AudioConfig.fromStreamInput(push);
    // 数字は読み方に直してから渡す（「7:00」のままだと、話した「seven」が言い落とし扱いになる。2026-11-18）
    const pa = paConfig(SDK, S.speakNumbers(refText), opts.nbestPhonemes, opts.prosody);
    recognizer = new SDK.SpeechRecognizer(cfg, audio);
    pa.applyTo(recognizer);
    // 1文30秒以内。万一終わらないときは 35 秒で入力を閉じて結果を受け取る
    timer = setTimeout(() => toScore(), 35000);
    const result = await new Promise((resolve, reject) => recognizer.recognizeOnceAsync(resolve, reject));
    toScore(); // 3 秒の無音で自動的に区切られたときも、ここでマイクを止めて採点中の表示にする
    if (result.reason === SDK.ResultReason.RecognizedSpeech) {
      const json = JSON.parse(result.properties.getProperty(SDK.PropertyId.SpeechServiceResponse_JsonResult));
      out = S.parsePron(json);
      if (!out) throw new Error("no_result");
    } else if (result.reason === SDK.ResultReason.NoMatch) {
      const why = noMatchWhy(SDK, result);
      recDiag = { why, plain: "", ...micStats(mic), pcm: mic.pcm, ref: refText };
      // 音が入っていれば、同じ音声を発音評価なしで認識し直す（発音評価が原因かどうかの切り分け。F0 は同時1件なので先に閉じる）
      if (mic.peak >= 0.01 && mic.pcm.length) {
        try { recognizer.close(); } catch (e) {}
        recognizer = null;
        recDiag.plain = "確認中…";
        step("聞き取れなかったので、原因を確認中");
        recDiag.plain = await plainRecognize(SDK, tk, mic.pcm);
        // 発音評価なしで言葉が取れたときだけ、設定を変えて評価し直す
        if (!/^(聞き取れず|エラー|（空）)/.test(recDiag.plain)) {
          const v = await retryVariants(SDK, tk, mic.pcm, refText, opts.nbestPhonemes, step);
          recDiag.variants = v.log;
          lastVariantDiag = `${new Date().toLocaleTimeString()} お手本「${refText}」 ${v.log}`;
          if (v.out) { out = v.out; out.via = v.via; }
        }
      }
      if (out) {
        // 設定を変えて評価できた。結果を使い、どの設定だったかを上に出す（原因の手がかり）
        showBanner(`（診断）通常の設定では聞き取れず、「${out.via}」で評価しました。${recDiag.variants}`);
        recDiag = null;
      } else {
        // マイクの音量がほぼゼロなら、声の大きさではなく録音そのものの問題。
        // 「声が小さい」と出すのは、Azure が無音と判断したときだけ（音があるのに認識できないときは別の原因）
        showBanner(mic.peak < 0.01
          ? `マイクの音がほとんど入っていません（最大音量 ${(mic.peak * 100).toFixed(1)}%）。ほかのアプリがマイクを使っていないか確認して、ページを開き直してください。`
          : mic.maxDb < OK_DB && why === "無音と判定"
            ? `声が小さかったようです（最大 ${mic.maxDb.toFixed(0)}dB、目安 ${OK_DB}dB）。マイクに近づくか、「マイクの感度」を上げてもう一度話してください。`
            : "声を聞き取れませんでした。マイクに近づいて、もう一度話してください。");
      }
    } else {
      const d = SDK.CancellationDetails.fromResult(result);
      showBanner(/429|Too many/i.test(d.errorDetails || "") ? "混み合っています。数秒おいてもう一度試してください。" : "評価できませんでした（" + (d.errorDetails || d.reason) + "）");
      if (/401|auth/i.test(d.errorDetails || "")) tokenCache = null;
    }
  } catch (e) {
    out = null;
    if (e && e.message === "mic_stall") showBanner(MIC_STALL_MSG);
    else if (e && e.message !== "auth") showBanner(/Permission|NotAllowed/i.test(String(e)) ? "マイクの使用を許可してください。" : "評価できませんでした。もう一度試してください。");
  } finally {
    clearTimeout(timer);
    abortRec = null; stopRec = null;
    if (mic) { lastPeak = mic.peak; lastMaxDb = mic.maxDb; lastStats = { ...micStats(mic), ok: !!out }; }
    if (mic && sCur && refText === sCur.text) { const pcm = keepPcm(mic); myRec = pcm ? { key: refText, pcm } : null; } // 単語の練習（2〜4語）の録音では上書きしない
    try { mic && mic.close(); } catch (e) {}
    try { push && push.close(); } catch (e) {}
    try { recognizer && recognizer.close(); } catch (e) {}
    resetOutput(); // 受話口に向いたままにしない
    recording = false; recPhase = ""; scoreMsg = "";
    // マイクを許可した後は出力先の名前も取れるので、一覧を取り直す
    refreshOutputs().then(() => { if (!recording) renderShadow(); });
  }
  return out;
}

async function startAssessment() {
  if (recording || !sCur) return;
  const target = sCur;
  // 話された音の候補（nBestPhonemeCount）も受け取り、点の低い音が何に聞こえたかを出す（基本料金の範囲。v0.30.0）
  const r = await assessOnce(target.text, { prosody: st().prosody === true, nbestPhonemes: 5 });
  if (r && sCur === target) {
    const j = S.judgeScore(r, st().strictness);
    r.judge = j.score; r.ngCount = j.ng;
    sTries++; sUnderstood = sUnderstood || S.understood(r);
    sResult = r; drill = null; openWord = S.focusWord(r.words, st().strictness);
    // 「今回の最高」は判定点で比べる。同点なら要練習の単語が少ない方
    if (sBest == null || r.judge > sBest || (r.judge === sBest && r.ngCount < sBestNg)) { sBest = r.judge; sBestNg = r.ngCount; }
    queueSave(() => api("attempts", { method: "POST", body: JSON.stringify({ sentenceId: target.id, text: target.text, pron: r.pron, judge: r.judge, strictness: st().strictness, acc: r.acc, flu: r.flu, comp: r.comp, ...(r.pros != null ? { pros: r.pros, pronAz: r.pronAz } : {}), recognized: r.recognized, words: r.words }) }));
  }
  renderShadow();
}

function nextSentence() {
  const s = sCur; if (!s) return;
  const graded = sBest != null;
  if (sBest != null) {
    const prev = data.cards.sentence[s.id];
    const wasNew = !prev;
    // フレーズ帳で「言えなかった」ときは、発音の点にかかわらず「もう一度」（明日また思い出す）
    // 10回以上練習して「通じた」文は、「もう一度」にしない（卒業。v0.37.0）
    const { g, raw, tries } = sentenceGrade(s);
    // 苦手な音の練習で足した文（復習の時期がまだ来ていない）は、予定を進めない。最高点は記録し、「もう一度」なら明日に前倒し
    const extra = sExtra.has(s.id) && prev && prev.due > Date.now();
    if (!extra) noteRetention("sentence", prev, raw); // 定着率は卒業を入れず、点数どおりに数える
    if (!extra && wasDue(prev)) bumpLog("revSentLog"); // 1日の復習の上限に数える
    const next = extra ? (g === "again" ? S.applyTalkUse(prev, false) : { ...prev }) : S.nextState(prev, g);
    next.tries = tries;
    next.best = Math.max(prev && prev.best != null ? prev.best : 0, sBest);
    data.cards.sentence[s.id] = next;
    saveCard("sentence", s.id);
    if (wasNew) { bumpLog("newSentLog"); saveSettings(); }
    // その場で出し直すのは1回だけ（2回目の「もう一度」は明日に回す）
    if (g === "again" && !sRetried.has(s.id)) { sRetried.add(s.id); sQueue.splice(Math.min(3, sQueue.length), 0, s); }
    sDone++;
  }
  sCur = sQueue.shift() || null; resetBest(); sResult = null; openWord = -1;
  sRecall = { id: null, state: "ask" }; // 出し直しのときも、もう一度思い出すところから
  if (graded) habitTick("s");
  renderShadow();
}

/* ================= 会話ロールプレイ（Phase 2a） =================
   場面を選ぶ → 相手（AI）の最初の一言 → 「話す」で返事 → 相手の返事（読み上げ） … → 振り返り
   相手の発言は、最初は文字を隠す（聞き取り重視）。録音はシャドーイングと同じ仕組み（音量メーター・感度） */
let scenes = null, talk = null, seedScenes = null;
const micBusy = () => recording || !!(wRev && wRev.state === "listening") || !!(talk && talk.listening) || !!(comp && comp.state === "listening") || !!(story && story.listening);
async function loadScenes() {
  if (scenes) return scenes;
  if (!seedScenes) { try { seedScenes = await (await fetch("/seed/scenes.json", { cache: "no-store" })).json(); } catch (e) { seedScenes = []; } }
  // 共通の教材パックの場面（Table）を後ろに足す。同じ ID は元の教材を優先
  const ids = new Set(seedScenes.map((x) => x.id));
  scenes = [...seedScenes, ...((data.scenes || []).filter((x) => x && !ids.has(x.id)))];
  return scenes;
}
function talkCountToday() { const l = st().talkLog; return l && l.date === S.ymd() ? l.count : 0; }
const myTalkTurns = () => (talk ? talk.history.filter((t) => t.who === "me").length : 0);
const TALK_MAX = 8; // api/src/roleplay.js の MAX_TURNS と同じ
// 同じ場面でも毎回少し変える：相手の性格（ここから1つ）と、場面の変化球（scenes.json の twists から1つ）
const PERSONAS = ["friendly and patient", "busy and a bit brief", "talkative and speaks a little fast", "curious and asks a lot of questions", "calm and polite"];

const SCENE_PAGE = 20;
let talkPanel = "", sceneQ = "", sceneGroup = "all", sceneMax = SCENE_PAGE;
function renderSceneRows() {
  if (!$("scene-rows") || !scenes) return;
  const groups = [...new Set(scenes.map((x) => x.group || "その他"))], played = st().scenePlayed || {};
  if (sceneGroup !== "all" && !groups.includes(sceneGroup)) sceneGroup = "all";
  $("scene-groups").innerHTML = [["all", "すべて"], ...groups.map((g) => [g, g])].map(([k, l]) => `<button class="fchip" data-scene-group="${esc(k)}" aria-pressed="${k === sceneGroup}">${esc(l)}</button>`).join("");
  // 新しく届いた場面を上に
  const hit = S.findScenes(scenes, { q: sceneQ, group: sceneGroup }).sort((a, b) => ((b.added || "") > (a.added || "") ? 1 : (b.added || "") < (a.added || "") ? -1 : 0));
  const rest = hit.length - sceneMax, today = S.ymd(), md = (d) => `${+d.slice(5, 7)}/${+d.slice(8)}`;
  $("scene-rows").innerHTML = (hit.length ? `<div class="list">${hit.slice(0, sceneMax).map((x) => `<button class="li scene-li" data-scene="${esc(x.id)}"><span class="scene-emoji" aria-hidden="true">${esc(x.emoji || "💬")}</span>
      <span class="grow"><b>${esc(x.title)}</b><span class="m">${esc(x.goal_ja || "")}</span></span><span class="m">${played[x.id] ? md(played[x.id]) : x.added === today ? "新着" : ""}</span></button>`).join("")}</div>`
    : `<div class="list"><div class="li"><span class="note">見つかりませんでした。別の言葉か、分野を「すべて」にして探してください。</span></div></div>`)
    + (rest > 0 ? `<button class="btn" id="scene-next" style="width:100%;justify-content:center;margin-top:12px">さらに表示（残り${rest}件）</button>` : "");
  if ($("scene-next")) $("scene-next").onclick = () => { sceneMax += SCENE_PAGE; renderSceneRows(); };
}
async function renderTalk() {
  const v = $("view-talk");
  counts();
  if (story && !talk) return renderStory(v);
  if (!talk) {
    const list = await loadScenes();
    if (talk) return renderTalk();
    // 今日のおすすめ1つ → 持ちネタ・フレーズ帳・会話の道具（押した1つだけ開く） → ほかの場面を検索（v0.41.0）
    const rec = S.recommendScene(list, st().scenePlayed, S.ymd());
    const panels = [...(storyTopics().length ? [["story", "持ちネタ"]] : []), ["phrase", "フレーズ帳"], ["tools", "会話の道具"]];
    if (!panels.some(([k]) => k === talkPanel)) talkPanel = "";
    const panel = talkPanel === "story" ? storyListHTML() : talkPanel === "phrase" ? phrasebookHTML()
      : talkPanel === "tools" ? `<div class="card phrasebook"><p class="note" style="margin:0">全部聞き取れなくても、聞き返したり確かめたりすれば会話は続けられます。「＋保存」でフレーズ帳に入り、シャドーイングで練習できます。</p>${toolsListHTML()}</div>` : "";
    v.innerHTML = `<div style="display:flex;flex-direction:column;gap:14px">
      ${rec ? `<article class="card reco"><span class="reco-k">今日のおすすめ${talkCountToday() ? `（今日 ${talkCountToday()}回 話しました）` : ""}</span>
        <div><h2>${esc(rec.title)}</h2><p>${esc(rec.goal_ja || "")}</p></div>
        ${(rec.targets || []).length ? `<p>使ってみたい表現　<b>${rec.targets.map(esc).join("・")}</b></p>` : ""}
        <button class="btn" data-scene="${esc(rec.id)}">会話を始める</button></article>` : ""}
      <div class="tri">${panels.map(([k, l]) => `<button data-talk-panel="${k}" aria-expanded="${talkPanel === k}">${l}</button>`).join("")}</div>
      ${panel ? `<div class="talk-panel">${panel}</div>` : ""}
      <h2 class="sec-h">ほかの場面から選ぶ</h2>
      <input id="scene-q" type="search" class="textin find" aria-label="場面を検索" placeholder="場面を検索" autocomplete="off" enterkeyhint="search">
      <div class="fchips" role="group" aria-label="分野" id="scene-groups"></div>
      <div id="scene-rows">${list.length ? "" : emptyCard("場面を読み込めませんでした", "ページを開き直してください。")}</div>
    </div>`;
    $("scene-q").value = sceneQ;
    $("scene-q").oninput = (e) => { sceneQ = e.target.value; sceneMax = SCENE_PAGE; renderSceneRows(); };
    if (list.length) renderSceneRows();
    return;
  }
  const sc = talk.scene;
  if (talk.review) return renderTalkReview(v);
  const ended = talk.ended || myTalkTurns() >= TALK_MAX;
  const bubbles = talk.history.map((t, i) => t.who === "ai"
    ? `<div class="bubble ai"><div class="${t.shown ? "" : "veil"}" ${t.shown ? "" : 'aria-label="文字は隠れています"'}>${esc(t.text)}</div>
        <div class="tools"><button class="iconbtn" data-say="${esc(t.text)}" aria-label="もう一度聞く">${SPK}</button><button class="iconbtn" data-say="${esc(t.text)}" data-rate="0.7" aria-label="ゆっくり聞く">${SLOW}</button><button class="linkbtn" data-say="${esc(t.text)}" data-rate="0.5">さらにゆっくり</button>
        ${t.shown ? "" : `<button class="linkbtn" data-reveal="${i}">文字を見る</button>`}<button class="linkbtn" data-talk-ja="${i}" aria-expanded="${t.jaShown ? "true" : "false"}" ${t.jaBusy ? "disabled" : ""}>${t.jaBusy ? "訳を作っています…" : t.jaShown ? "訳を隠す" : "訳を見る"}</button></div>
        ${t.jaShown ? `<p class="tr" style="margin:4px 0 0">${t.ja ? esc(t.ja) : '<span class="note">訳を作れませんでした。もう一度「訳を見る」を押してください。</span>'}</p>` : ""}
        ${t.help ? `<p class="help">💡 ${esc(t.help)}</p>` : ""}</div>`
    : `<div class="bubble me">${esc(t.text)}${t.pcm ? `<div class="tools"><button class="iconbtn mine" data-mine="${i}" aria-label="自分の声を聞く">🎧</button></div>` : ""}</div>`).join("");
  v.innerHTML = `<article class="card talk">
    <div class="row between"><span class="chip">${esc(sc.emoji || "")} ${esc(sc.title)}</span><button class="linkbtn" id="talk-quit">やめる</button></div>
    <p class="note" style="margin:0">目的：${esc(sc.goal_ja || "")}</p>
    ${talk.targets.length ? `<p class="note targets" style="margin:0">使ってみたい表現：${talk.targets.map((t) => `<b>${esc(t)}</b>${talk.spaced.includes(t) ? '<span class="note">（復習）</span>' : ""}`).join(" / ")}</p>` : ""}
    <details id="talk-tools" ${talk.toolsOpen ? "open" : ""}><summary class="note">🧰 聞き返し・つなぎの表現</summary><div style="margin-top:6px">${toolsListHTML()}</div></details>
    <details id="talk-phrases" ${talk.phrasesOpen ? "open" : ""}><summary class="note">使えるフレーズ</summary><div class="list" style="margin-top:6px">${(sc.phrases || []).map((p) => `<div class="li"><button class="iconbtn" data-say="${esc(p.en)}" aria-label="読み上げ">${SPK}</button><div class="grow"><div class="s">${esc(p.en)}</div><div class="m">${esc(p.ja)}</div></div>${saveBtn(p.en, p.ja, "scene")}</div>`).join("")}</div></details>
    <div class="talk-log" aria-live="polite">${bubbles}${talk.waiting ? '<div class="bubble ai note">…</div>' : ""}</div>
    ${talk.hint ? `<div class="hintbox"><div class="row between"><b>${esc(talk.hint.en)}</b><button class="iconbtn" data-say="${esc(talk.hint.en)}" aria-label="読み上げ">${SPK}</button></div>
      ${talk.hint.alt ? `<p class="note" style="margin:4px 0 0">別の言い方：${esc(talk.hint.alt)}</p>` : ""}${talk.hint.note ? `<p class="note" style="margin:2px 0 0">${esc(talk.hint.note)}</p>` : ""}<div style="margin-top:4px">${saveBtn(talk.hint.en, talk.hintJa || "", "hint")}</div></div>` : ""}
    ${ended
      ? `<p class="note" style="margin:0">${talk.goalReached ? "🎉 目的を達成しました。" : "会話はここまでです。"}振り返りをしましょう。</p>`
      : `${talk.listening ? listenBtn("talk-rec", "話し終わったら「■ 話し終わった」を押すと相手に届きます") : `<button class="btn primary" id="talk-rec" ${talk.waiting ? "disabled" : ""}>${MIC}${talk.waiting ? "相手が考えています…" : "話す"}</button>`}
        ${talk.listening ? `<div class="meter" role="img" aria-label="マイクの音量。縦線を超えれば十分です"><i id="mic-level"></i></div><p class="note" id="mic-label" style="margin:-8px 0 0">マイクを準備しています…</p>` : ""}
        <div class="row">${talk.hintOpen
          ? `<input id="hint-ja" class="textin" placeholder="言いたいことを日本語で" maxlength="200"><button class="btn" id="hint-go">英語にする</button>`
          : `<button class="btn" id="hint-open">💡 日本語で言いたいこと</button>`}</div>`}
    <button class="btn ${ended ? "primary" : ""}" id="talk-review" ${myTalkTurns() && !talk.waiting && !talk.listening ? "" : "disabled"}>終わって振り返る</button>
  </article>`;
  $("talk-phrases").ontoggle = () => { talk.phrasesOpen = $("talk-phrases").open; };
  $("talk-tools").ontoggle = () => { talk.toolsOpen = $("talk-tools").open; };
  $("talk-quit").onclick = () => { if (!talk.listening && (!myTalkTurns() || confirm("会話をやめますか？（振り返りはしません）"))) { stopAudio(); talk = null; renderTalk(); } };
  if ($("talk-rec")) $("talk-rec").onclick = () => (talk.listening ? listenStop && listenStop() : talkListen());
  if ($("hint-open")) $("hint-open").onclick = () => { talk.hintOpen = true; renderTalk().then(() => $("hint-ja") && $("hint-ja").focus()); };
  if ($("hint-go")) $("hint-go").onclick = talkHint;
  if ($("hint-ja")) $("hint-ja").onkeydown = (e) => { if (e.key === "Enter" && !e.isComposing) talkHint(); };
  $("talk-review").onclick = talkReview;
  v.querySelectorAll("[data-reveal]").forEach((b) => (b.onclick = () => { talk.history[+b.dataset.reveal].shown = true; renderTalk(); }));
  v.querySelectorAll("[data-mine]").forEach((b) => (b.onclick = () => playMine(talk.history[+b.dataset.mine].pcm)));
  v.querySelectorAll("[data-talk-ja]").forEach((b) => (b.onclick = () => talkJa(+b.dataset.talkJa)));
  const log = v.querySelector(".talk-log"); if (log && log.lastElementChild) log.lastElementChild.scrollIntoView({ block: "nearest" });
}

/* 振り返り：使えた会話の道具と、聞き返しのきっかけに聞き返せたか（AI を使わず、発言の文字から調べる） */
function toolsReviewHTML() {
  const mine = talk.history.filter((t) => t.who === "me").map((t) => t.text);
  const used = S.toolsUsed(mine);
  const ci = talk.history.findIndex((t) => t.who === "ai" && t.challenge);
  const next = ci >= 0 ? talk.history.slice(ci + 1).find((t) => t.who === "me") : null;
  let ch = "";
  if (ci >= 0 && next) {
    ch = S.isClarify(next.text)
      ? `<p class="note" style="margin:6px 0 0;color:var(--good)">✓ 相手が少し難しい言い方をした場面で、聞き返せました。</p>`
      : `<p class="note" style="margin:6px 0 0">相手が少し難しい言い方をした場面がありました：「${esc(talk.history[ci].text)}」<br>分からないときは「What do you mean by ...?」や「Sorry, could you say that again?」と聞き返して大丈夫です。</p>`;
  }
  return `<div><b class="note">🧰 会話の道具</b>${used.length
    ? `<div class="row" style="margin-top:4px">${used.map((t) => `<span class="chip used">✓ ${esc(t.en)}</span>`).join("")}</div>`
    : `<p class="note" style="margin:4px 0 0">今回は使いませんでした。会話の画面の「🧰 聞き返し・つなぎの表現」から1つ選んで、次の会話で使ってみましょう。</p>`}${ch}</div>`;
}
/* 振り返りの一番上：何回通じたか（指摘より先に見せる。v0.37.0） */
function understoodHTML() {
  const u = S.talkUnderstood(talk.history);
  if (!u.total) return "";
  return `<div class="verdict ${u.ok * 2 >= u.total ? "ok" : "mid"}" role="status"><b>${u.total}回中${u.ok}回、通じました</b>
    ${u.missed.length ? `<span>伝わりにくかった発言：${u.missed.slice(0, 3).map((x) => `「${esc(x)}」`).join("")}</span>` : `<span>すべて相手に伝わりました。</span>`}</div>`;
}
function renderTalkReview(v) {
  const r = talk.review, sc = talk.scene;
  v.innerHTML = `<article class="card talk">
    <div class="row between"><span class="chip">${esc(sc.emoji || "")} ${esc(sc.title)}・振り返り</span>${r.goal_reached ? '<span class="chip">🎉 目的達成</span>' : ""}</div>
    ${understoodHTML()}
    ${r.summary_ja ? `<p style="margin:0">${esc(r.summary_ja)}</p>` : ""}
    ${(r.targets || []).length ? `<div><b class="note">使ってみたい表現</b><div class="row" style="margin-top:4px">${r.targets.map((t) => `<span class="chip ${(r.targets_used || []).includes(t) ? "used" : ""}">${(r.targets_used || []).includes(t) ? "✓" : "–"} ${esc(t)}</span>`).join("")}</div>
      ${(r.wordUpdates || []).length ? `<p class="note" style="margin:6px 0 0">単語帳に反映：${r.wordUpdates.map((u) => `${esc(u.word)} → ${u.used ? "使えたので次回を " + u.when + " に" : "次回を " + u.when + " に前倒し"}`).join("、")}</p>` : ""}</div>` : ""}
    ${toolsReviewHTML()}
    ${r.good.length ? `<div><b class="note">よかった点</b><ul class="rv">${r.good.map((g) => `<li>${esc(g)}</li>`).join("")}</ul></div>` : ""}
    ${r.corrections.length ? `<div><b class="note">もっと自然な言い方</b><div class="list" style="margin-top:6px">${r.corrections.map((c) => `<div class="li"><div class="grow"><div class="m">あなた：${esc(c.you)}</div><div class="s">→ ${esc(c.better)}</div>${c.note ? `<div class="m">${esc(c.note)}</div>` : ""}</div><button class="iconbtn" data-say="${esc(c.better)}" aria-label="読み上げ">${SPK}</button>${saveBtn(c.better, c.ja || "", "correction", c.you)}</div>`).join("")}</div></div>` : ""}
    ${r.phrases.length ? `<div><b class="note">覚えたいフレーズ</b><div class="list" style="margin-top:6px">${r.phrases.map((p) => `<div class="li"><button class="iconbtn" data-say="${esc(p.en)}" aria-label="読み上げ">${SPK}</button><div class="grow"><div class="s">${esc(p.en)}</div><div class="m">${esc(p.ja)}</div></div>${saveBtn(p.en, p.ja, "review")}</div>`).join("")}</div>
      <p class="note" style="margin:6px 0 0">「＋保存」でフレーズ帳に入り、シャドーイングで練習できます。</p></div>` : ""}
    <details><summary class="note">会話の全文</summary><div class="talk-log" style="margin-top:8px">${talk.history.map((t) => `<div class="bubble ${t.who}">${esc(t.text)}${t.ja ? `<p class="tr" style="margin:4px 0 0">${esc(t.ja)}</p>` : ""}</div>`).join("")}</div></details>
    <div class="row"><button class="btn primary" id="talk-again" style="width:auto;flex:1">同じ場面をもう一度</button><button class="btn" id="talk-menu">場面を選ぶ</button></div>
  </article>`;
  $("talk-again").onclick = () => startTalk(sc.id);
  $("talk-menu").onclick = () => { talk = null; renderTalk(); };
}

/* 使ってみたい表現：場面の表現（その日の単語）を最大2つ ＋ 単語帳で復習の時期が近い語を1〜2つ（合計3つまで）。
   覚えた語を、日をあけて別の場面で思い出して使う練習にする */
function talkTargets(sc) {
  const own = (sc.targets || []).slice(0, 2);
  const spaced = S.pickSpacedWords(data.words, data.cards.word, own, 3 - own.length).map((w) => w.word);
  return { targets: [...own, ...spaced], spaced };
}
const findWordByText = (t) => data.words.find((w) => String(w.word).toLowerCase() === String(t).toLowerCase());
/* 振り返りの結果を単語帳の予定に反映（使えた：次回を延ばす／使えなかった：明日に前倒し）。まだ覚えていない語は対象外 */
function applyTalkToWords(r) {
  const out = [];
  for (const t of r.targets || []) {
    const w = findWordByText(t); if (!w) continue;
    const used = (r.targets_used || []).includes(t);
    const next = S.applyTalkUse(data.cards.word[w.id], used);
    if (!next) continue;
    const changed = next.due !== data.cards.word[w.id].due;
    data.cards.word[w.id] = next;
    if (changed) saveCard("word", w.id);
    const d = new Date(next.due);
    out.push({ word: w.word, used, when: `${d.getMonth() + 1}/${d.getDate()}` });
  }
  return out;
}

function startTalk(id) {
  const sc = (scenes || []).find((x) => x.id === id); if (!sc) return;
  stopAudio(); showBanner("");
  const pick = (a) => (a && a.length ? a[Math.floor(Math.random() * a.length)] : "");
  const tg = talkTargets(sc);
  talk = { scene: sc, targets: tg.targets, spaced: tg.spaced, twist: pick(sc.twists), persona: pick(PERSONAS), history: [{ who: "ai", text: sc.opener, ja: sc.opener_ja || "", shown: false }], listening: false, waiting: false, ended: false, goalReached: false, hint: null, hintOpen: false, review: null,
    // 聞き返しのきっかけ：学習者の2〜4回目の発言への返事で1回だけ、少し難しい言い方をしてもらう
    challengeAt: 2 + Math.floor(Math.random() * 3) };
  renderTalk();
  say(sc.opener, 0.9);
}

// 訳を見る：AI が返事の訳（reply_ja）を返し忘れたときは、押したときに訳だけ作る（2026-11-18）
async function talkJa(i) {
  const t = talk && talk.history[i];
  if (!t || t.jaBusy) return;
  if (t.ja || t.jaShown) { t.jaShown = !t.jaShown; renderTalk(); return; }
  t.jaBusy = true; renderTalk();
  try { const r = await talkApi({ action: "ja", text: t.text }); t.ja = (r && r.ja) || ""; } catch (e) {}
  t.jaBusy = false; t.jaShown = true;
  if (talk && talk.history[i] === t) renderTalk();
}
async function talkApi(body) {
  try {
    const scene = { ...talk.scene, targets: talk.targets, twist: talk.twist, persona: talk.persona };
    return await api("roleplay", { method: "POST", body: JSON.stringify({ scene, history: talk.history.map(({ who, text }) => ({ who, text })), ...body }) });
  } catch (e) {
    showBanner(e.status === 429 ? "今日の会話の上限に達しました。また明日どうぞ。" : e.status === 503 ? "AI の設定（FOUNDRY_ENDPOINT など）がないため、会話できません。" : "AI の応答を受け取れませんでした。もう一度試してください。");
    throw e;
  }
}

/* 録音して文字にする（発音評価なし）。会話と瞬間作文で共用。呼ぶ前に「聞き取り中」の画面（音量メーター）を出しておく。
   聞き取れなかったときは理由をバナーに出して "" を返す */
/* 押して話す（v0.20.1）：シャドーイングと同じく「■ 話し終わった」で入力を閉じる。
   入力を閉じると、Azure は無音を待たずにその時点までの音声で結果を返す。
   考えながら話しても途中で切れないよう、区切りの無音は上限の 5 秒、話し始めるまでの待ちは 15 秒
   （Speech_SegmentationSilenceTimeoutMs は 100〜5000 ミリ秒。Microsoft Learn「How to recognize speech」で確認） */
let listenStop = null, listenPhase = "";
const listenBtn = (id, label) => listenPhase === "text"
  ? `<button class="btn primary scoring" id="${id}" disabled aria-busy="true"><span class="spin" aria-hidden="true"></span>文字にしています…</button>`
  : `<button class="btn primary rec" id="${id}">■ 話し終わった</button>
     <p class="note" style="margin:0">${label || "言い終わったら「■ 話し終わった」を押してください"}（5秒黙ると自動でも止まります）。</p>`;
async function listenText(onPhase) {
  const SDK = window.SpeechSDK;
  let recognizer = null, mic = null, push = null, timer = null, text = "", stopped = false;
  listenPhase = "listen";
  const stop = () => {
    if (stopped) return; stopped = true;
    try { mic && mic.close(); } catch (e) {}
    try { push && push.close(); } catch (e) {}
    listenPhase = "text"; if (onPhase) onPhase();
  };
  listenStop = stop;
  try {
    push = SDK.AudioInputStream.createPushStream(SDK.AudioStreamFormat.getWaveFormatPCM(16000, 16, 1));
    mic = await openMic((buf) => { try { push.write(buf); } catch (e) {} }, updateMeter);
    abortRec = () => { try { mic.close(); push.close(); } catch (e) {} };
    if (stopped) { try { mic.close(); } catch (e) {} } // マイクの準備中に止めた
    const tk = await speechToken();
    const cfg = SDK.SpeechConfig.fromAuthorizationToken(tk.token, tk.region);
    cfg.speechRecognitionLanguage = "en-US";
    cfg.setProperty(SDK.PropertyId.Speech_SegmentationSilenceTimeoutMs, "5000");
    cfg.setProperty(SDK.PropertyId.SpeechServiceConnection_InitialSilenceTimeoutMs, "15000");
    recognizer = new SDK.SpeechRecognizer(cfg, SDK.AudioConfig.fromStreamInput(push));
    timer = setTimeout(stop, 35000);
    const result = await new Promise((resolve, reject) => recognizer.recognizeOnceAsync(resolve, reject));
    stop(); // 5 秒の無音で自動的に区切られたときも、ここでマイクを止める
    if (result.reason === SDK.ResultReason.RecognizedSpeech) text = (result.text || "").trim();
    else if (result.reason === SDK.ResultReason.NoMatch) {
      showBanner(mic && mic.maxDb < OK_DB ? `声が小さかったようです（最大 ${mic.maxDb.toFixed(0)}dB）。マイクに近づくか、「マイクの感度」を上げてもう一度話してください。` : "聞き取れませんでした。もう一度話してください。");
    } else {
      const d = SDK.CancellationDetails.fromResult(result);
      showBanner("聞き取れませんでした（" + (d.errorDetails || d.reason) + "）");
      if (/401|auth/i.test(d.errorDetails || "")) tokenCache = null;
    }
  } catch (e) {
    if (e && e.message === "mic_stall") showBanner(MIC_STALL_MSG);
    else showBanner(/Permission|NotAllowed/i.test(String(e)) ? "マイクの使用を許可してください。" : "聞き取れませんでした。もう一度試してください。");
  } finally {
    clearTimeout(timer);
    abortRec = null; listenStop = null; listenPhase = "";
    if (mic) { lastPeak = mic.peak; lastMaxDb = mic.maxDb; lastStats = micStats(mic); }
    lastHeard = text ? keepPcm(mic) : null;
    try { mic && mic.close(); } catch (e) {}
    try { push && push.close(); } catch (e) {}
    try { recognizer && recognizer.close(); } catch (e) {}
    // このあと結果を読み上げることがあるので、AudioContext は閉じない（iPhone はタップの外で作り直すと鳴らない）
    setAudioSession("playback");
  }
  return text;
}
async function talkListen() {
  if (!talk || micBusy()) return;
  const SDK = window.SpeechSDK;
  if (!SDK) { showBanner("音声認識の部品を読み込めていません。ページを開き直してください。"); return; }
  stopAudio();
  unlockAudio();
  if (!audioCtx) { showBanner("このブラウザでは録音できません。"); return; }
  // 「日本語で言いたいこと」の英文は、見ながら話せるように聞き取り中も残す（相手が返事をしたら消す）
  talk.listening = true; talk.hintOpen = false; renderTalk(); showBanner("");
  const text = await listenText(() => talk && renderTalk());
  if (talk) talk.listening = false;
  if (!talk) return;
  if (!text) { renderTalk(); return; }
  talk.history.push({ who: "me", text, pcm: lastHeard }); // 録音は端末のメモリだけ（会話の記録には保存しない）
  lastHeard = null;
  talk.waiting = true; renderTalk();
  try {
    const challenge = myTalkTurns() === talk.challengeAt;
    const r = await talkApi({ action: "turn", ...(challenge ? { challenge: true } : {}) });
    if (!talk) return;
    if (typeof r.understood === "boolean") talk.history[talk.history.length - 1].understood = r.understood; // 通じたか（振り返りで数える）
    talk.history.push({ who: "ai", text: r.reply, ja: r.reply_ja || "", shown: false, help: r.help_ja || "", ...(challenge ? { challenge: true } : {}) });
    talk.hint = null; // 発言が相手に届いたら、使ったヒントは片付ける
    talk.goalReached = talk.goalReached || !!r.goal_reached;
    talk.ended = !!r.end || myTalkTurns() >= TALK_MAX;
    say(r.reply, 0.9);
  } catch (e) {
    talk.history.pop(); // 送れなかった発言は取り消して、もう一度話せるようにする
  } finally {
    if (talk) { talk.waiting = false; renderTalk(); }
  }
}

async function talkHint() {
  const ja = ($("hint-ja") && $("hint-ja").value.trim()) || "";
  if (!ja || !talk || talk.waiting) return;
  talk.waiting = true; renderTalk();
  try { const r = await talkApi({ action: "hint", ja }); if (talk) { talk.hint = r; talk.hintJa = ja; talk.hintOpen = false; } }
  catch (e) {}
  finally { if (talk) { talk.waiting = false; renderTalk(); } }
}

async function talkReview() {
  if (!talk || !myTalkTurns() || talk.waiting) return;
  stopAudio();
  talk.waiting = true; renderTalk();
  try {
    const r = await talkApi({ action: "review" });
    if (!talk) return;
    talk.review = r;
    talk.review.wordUpdates = applyTalkToWords(r);
    const today = S.ymd();
    if (!st().talkLog || st().talkLog.date !== today) st().talkLog = { date: today, count: 0 };
    st().talkLog.count++;
    st().scenePlayed = S.markPlayed(st().scenePlayed, talk.scene.id, today); // おすすめで、まだ話していない場面を先に出すため
    saveSettings();
    { const ts = talkStats(), h = habit(); h.totals = h.totals || {}; h.totals.tools = (h.totals.tools || 0) + ts.tools; if (ts.clarify) h.totals.clarify = (h.totals.clarify || 0) + 1; }
    habitTick("t");
  } catch (e) {}
  finally { if (talk) { talk.waiting = false; renderTalk(); } }
}

/* ================= 持ちネタ（Phase 2e、v0.33.0） =================
   自己紹介・仕事など、会話でよく聞かれる6つの話題。日本語メモ → AI が30〜60秒の台本 → シャドーイング（フレーズ帳に入れる）
   → 相手の問いかけを聞いて、台本なしで話す → AI が台本と比べて指摘。
   話題の一覧は API（api/src/story.js）が /api/state で返す。記録は Table の story（話した英文そのものは保存しない）。
   録音は端末のメモリにだけ置き、文字にした英文だけを API に送る */
const STORY_MAX_SEC = 90;
let story = null; // { id, memo, editing, busy, listening, result, pcm, showKeys, showJa }
let stOpen = true; // 持ちネタの一覧の開閉（描き直しても保つ）
const storyTopics = () => data.storyTopics || [];
const storyRec = (id) => (data.stories || []).find((x) => x.id === id) || null;
const storyScene = (t) => `持ちネタ：${t.title}`;
const STORY_GRADE = { great: ["◎", "よく言えました"], ok: ["○", "伝わります"], retry: ["✕", "もう一度"] };
function storyListHTML() {
  const ts = storyTopics();
  if (!ts.length) return "";
  const made = ts.filter((t) => { const r = storyRec(t.id); return r && r.script; }).length;
  return `<details class="card phrasebook" id="storybook" ${stOpen ? "open" : ""}><summary><b>🎤 持ちネタ</b> <span class="note">台本 ${made}/${ts.length}</span></summary>
    <p class="note" style="margin:8px 0">よく聞かれる話題を、台本なしで30〜60秒話せるようにします。日本語のメモから台本を作り、シャドーイングで覚えてから、相手の問いかけに答えます。</p>
    <div class="scene-list">${ts.map((t) => {
      const r = storyRec(t.id), last = r && r.tries && r.tries[0];
      const status = !r || !r.script ? "まだ台本がありません" : last ? `${STORY_GRADE[last.grade] ? STORY_GRADE[last.grade][0] : ""} 前回 ${S.ymd(Date.parse(last.at))}・${last.seconds || 0}秒（${r.tries.length}回）` : "台本あり・まだ話していません";
      return `<button class="scene-btn" data-story="${esc(t.id)}"><span class="scene-emoji" aria-hidden="true">${esc(t.emoji)}</span><span class="grow"><b>${esc(t.title)}</b><span class="note" style="display:block">${esc(status)}</span></span></button>`;
    }).join("")}</div></details>`;
}
function openStory(id) {
  const t = storyTopics().find((x) => x.id === id); if (!t || micBusy()) return;
  stopAudio(); showBanner("");
  const r = storyRec(id);
  story = { id, memo: (r && r.memo) || "", editing: !(r && r.script), busy: "", listening: false, result: null, pcm: null, showKeys: false, showJa: false };
  renderTalk(); window.scrollTo(0, 0);
}
async function storyApi(body) {
  try { return await api("story", { method: "POST", body: JSON.stringify({ topic: story.id, ...body }) }); }
  catch (e) {
    showBanner(e.status === 429 ? "今日の持ちネタの AI の上限に達しました。また明日どうぞ。" : e.status === 503 ? "AI の設定（FOUNDRY_ENDPOINT など）がないため、使えません。" : e.status === 502 ? "台本を作れませんでした。メモを少し詳しくして、もう一度試してください。" : "AI の応答を受け取れませんでした。もう一度試してください。");
    throw e;
  }
}
function storyKeep(item) {
  if (!item) return;
  data.stories = (data.stories || []).filter((x) => x.id !== item.id).concat(item);
}
async function storyMakeScript() {
  if (!story || story.busy) return;
  const memo = (($("story-memo") && $("story-memo").value) || story.memo).trim();
  story.memo = memo;
  if (memo.length < 10) { showBanner("メモをもう少し書いてください（10文字以上）。"); return; }
  const r0 = storyRec(story.id);
  if (r0 && r0.script && !confirm("台本を作り直しますか？（シャドーイングに入れた文はそのまま残ります）")) return;
  story.busy = "script"; renderTalk();
  try { const r = await storyApi({ action: "script", memo }); if (story) { storyKeep(r.item); story.editing = false; story.result = null; } }
  catch (e) {}
  finally { if (story) { story.busy = ""; renderTalk(); } }
}
async function storySaveMemo() {
  if (!story) return;
  const memo = (($("story-memo") && $("story-memo").value) || "").trim();
  story.memo = memo;
  try { const r = await storyApi({ action: "memo", memo }); storyKeep(r.item); showBanner("メモを保存しました。"); } catch (e) {}
}
/* 台本の文をフレーズ帳に入れる（シャドーイングに出る）。すでに入っている文は飛ばす */
async function storyToShadow() {
  const t = storyTopics().find((x) => x.id === story.id), r = storyRec(story.id);
  if (!t || !r || !r.script || story.busy) return;
  story.busy = "phrase"; renderTalk();
  let n = 0, full = false;
  for (const s of r.script) {
    if (isSaved(s.en)) continue;
    try { await addPhrase({ text: s.en, ja: s.ja, from: "story", scene: storyScene(t), sceneId: "story-" + t.id }); n++; }
    catch (e) { if (e.status === 409) { full = true; break; } }
  }
  showBanner(full ? "フレーズ帳がいっぱいです（500件まで）。使わないものを削除してください。" : n ? `${n}文をシャドーイングに入れました（今日のシャドーイングの最後に出ます）。` : "台本の文はすべてシャドーイングに入っています。");
  if (story) { story.busy = ""; renderTalk(); }
  counts();
}
/* 台本を続けて読み上げる（1文ずつ、読み終わるのを待たずに順番に予約しないよう、文の長さから間をとる） */
let storyPlayTimer = null;
function storyPlayAll(rate) {
  const r = storyRec(story && story.id); if (!r || !r.script) return;
  stopStoryPlay(); stopAudio();
  const list = r.script.map((s) => s.en);
  const step = (i) => {
    if (!story || i >= list.length) { storyPlayTimer = null; return; }
    say(list[i], rate);
    const sec = (list[i].split(/\s+/).length / (150 * rate)) * 60 + 0.9; // 1分150語の目安＋間
    storyPlayTimer = setTimeout(() => step(i + 1), sec * 1000);
  };
  step(0);
}
function stopStoryPlay() { if (storyPlayTimer) { clearTimeout(storyPlayTimer); storyPlayTimer = null; } }

/* 長く話す録音（最大90秒）を連続認識で文字にする。「■ 話し終わった」で止める。返り値 { text, seconds } */
async function listenLong(onPhase) {
  const SDK = window.SpeechSDK;
  let recognizer = null, mic = null, push = null, timer = null, stopped = false;
  const got = [];
  listenPhase = "listen";
  let doneFn = null, stopFn = null, errShown = false;
  const done = new Promise((r) => (doneFn = r)), stoppedP = new Promise((r) => (stopFn = r));
  const stop = () => {
    if (stopped) return; stopped = true; stopFn();
    try { mic && mic.close(); } catch (e) {}
    try { push && push.close(); } catch (e) {} // 入力を閉じると、残りの音声を文字にしてからセッションが終わる
    listenPhase = "text"; if (onPhase) onPhase();
  };
  listenStop = stop;
  let out = { text: "", seconds: 0 };
  try {
    push = SDK.AudioInputStream.createPushStream(SDK.AudioStreamFormat.getWaveFormatPCM(16000, 16, 1));
    mic = await openMic((buf) => { try { push.write(buf); } catch (e) {} }, updateMeter, STORY_MAX_SEC + 5);
    abortRec = () => { try { mic.close(); push.close(); } catch (e) {} };
    if (stopped) { try { mic.close(); push.close(); } catch (e) {} }
    const tk = await speechToken();
    const cfg = SDK.SpeechConfig.fromAuthorizationToken(tk.token, tk.region);
    cfg.speechRecognitionLanguage = "en-US";
    cfg.setProperty(SDK.PropertyId.Speech_SegmentationSilenceTimeoutMs, "1500");
    recognizer = new SDK.SpeechRecognizer(cfg, SDK.AudioConfig.fromStreamInput(push));
    recognizer.recognized = (_, e) => { if (e.result.reason === SDK.ResultReason.RecognizedSpeech && e.result.text) got.push(e.result.text.trim()); };
    recognizer.sessionStopped = () => doneFn();
    recognizer.canceled = (_, e) => {
      if (e && e.reason === SDK.CancellationReason.Error) { errShown = true; showBanner("聞き取れませんでした（" + (e.errorDetails || "") + "）"); if (/401|auth/i.test(e.errorDetails || "")) tokenCache = null; }
      doneFn();
    };
    timer = setTimeout(stop, STORY_MAX_SEC * 1000);
    await new Promise((resolve, reject) => recognizer.startContinuousRecognitionAsync(resolve, reject));
    // 止めたあと、残りの音声が文字になってセッションが終わるのを待つ（終わらなければ 10 秒で打ち切る）
    await Promise.race([done, stoppedP.then(() => sleep(10000))]);
  } catch (e) {
    stop(); errShown = true;
    if (e && e.message === "mic_stall") showBanner(MIC_STALL_MSG);
    else showBanner(/Permission|NotAllowed/i.test(String(e)) ? "マイクの使用を許可してください。" : "聞き取れませんでした。もう一度試してください。");
  } finally {
    clearTimeout(timer);
    try { recognizer && (await Promise.race([new Promise((r) => recognizer.stopContinuousRecognitionAsync(r, r)), sleep(3000)])); } catch (e) {}
    abortRec = null; listenStop = null; listenPhase = "";
    if (mic) { lastPeak = mic.peak; lastMaxDb = mic.maxDb; lastStats = micStats(mic); }
    const pcm = keepPcm(mic);
    out = { text: got.join(" ").trim(), seconds: pcm ? Math.round(pcm.length / 16000) : 0, pcm };
    if (!out.text && !errShown) showBanner(mic && mic.maxDb < OK_DB ? `声が小さかったようです（最大 ${mic.maxDb.toFixed(0)}dB）。マイクに近づくか、「マイクの感度」を上げてもう一度話してください。` : "聞き取れませんでした。もう一度話してください。");
    try { mic && mic.close(); } catch (e) {}
    try { push && push.close(); } catch (e) {}
    try { recognizer && recognizer.close(); } catch (e) {}
    setAudioSession("playback");
  }
  return out;
}
async function storySpeak() {
  if (!story || micBusy() || story.busy) return;
  if (!window.SpeechSDK) { showBanner("音声認識の部品を読み込めていません。ページを開き直してください。"); return; }
  stopStoryPlay(); stopAudio(); unlockAudio();
  if (!audioCtx) { showBanner("このブラウザでは録音できません。"); return; }
  story.listening = true; story.result = null; story.pcm = null; showBanner(""); renderTalk();
  const started = Date.now();
  const heard = await listenLong(() => story && renderTalk());
  if (!story) return;
  story.listening = false;
  if (!heard.text) { renderTalk(); return; }
  story.pcm = heard.pcm || null;
  story.busy = "check"; story.spoken = heard.text; renderTalk();
  try {
    const seconds = heard.seconds || Math.round((Date.now() - started) / 1000);
    const r = await storyApi({ action: "check", spoken: heard.text, seconds });
    if (!story) return;
    storyKeep(r.item);
    story.result = r.result;
    habitTick("t"); // 話す練習として、今日の「会話」のリングに数える
  } catch (e) {}
  finally { if (story) { story.busy = ""; renderTalk(); } }
}
function storyResultHTML(t, res) {
  const g = STORY_GRADE[res.grade] || STORY_GRADE.ok;
  const li = (a, mark) => a.map((x) => `<li>${mark} ${esc(x)}</li>`).join("");
  return `<article class="card" style="gap:8px" aria-live="polite">
    <div class="row between"><h2 style="margin:0;font-size:18px">${g[0]} ${g[1]}</h2><span class="note">${res.seconds || 0}秒・${res.words}語${res.wpm ? `・1分あたり ${res.wpm}語` : ""}</span></div>
    ${story.pcm ? `<div class="row"><button class="btn" id="story-mine">🎧 自分の声を聞く</button></div>` : ""}
    ${story.spoken ? `<details><summary class="note">聞き取った内容</summary><p class="note" style="margin:4px 0 0">${esc(story.spoken)}</p></details>` : ""}
    ${res.good ? `<p style="margin:0">👍 ${esc(res.good)}</p>` : ""}
    ${res.covered.length || res.missed.length ? `<ul class="note" style="margin:0;padding-left:0;list-style:none">${li(res.covered, "✓")}${li(res.missed, "－ 言えなかった：")}</ul>` : ""}
    ${res.fixes.length ? `<h3 class="scene-group">直すと良いところ</h3><div class="list">${res.fixes.map((f) => `<div class="li"><button class="iconbtn" data-say="${esc(f.better)}" aria-label="読み上げ">${SPK}</button>
        <div class="grow">${f.said ? `<div class="m"><s>${esc(f.said)}</s></div>` : ""}<div class="s">${esc(f.better)}</div>${f.note ? `<div class="m">${esc(f.note)}</div>` : ""}</div>
        ${isSaved(f.better) ? `<span class="note saved">✓ 保存済み</span>` : `<button class="linkbtn save-ph" data-phrase="${esc(f.better)}" data-ja="" data-before="${esc(f.said)}" data-from="story" data-scene="${esc(storyScene(t))}" data-scene-id="story-${esc(t.id)}">＋保存</button>`}</div>`).join("")}</div>` : ""}
    ${res.tip ? `<p class="note" style="margin:0">💡 次は：${esc(res.tip)}</p>` : ""}
    ${res.better ? `<details><summary class="note">自分の言ったことを自然に言い直すと</summary><div class="row" style="margin-top:6px;align-items:flex-start"><button class="iconbtn" data-say="${esc(res.better)}" aria-label="読み上げ">${SPK}</button><p style="margin:0" class="grow">${esc(res.better)}</p></div></details>` : ""}
  </article>`;
}
function renderStory(v) {
  const t = storyTopics().find((x) => x.id === story.id);
  if (!t) { story = null; return renderTalk(); }
  const r = storyRec(t.id) || {};
  const script = r.script || [];
  const inShadow = script.filter((s) => isSaved(s.en)).length;
  const busy = story.busy, listening = story.listening;
  const memoCard = `<article class="card" style="gap:8px">
      <h3 style="margin:0">① 話す内容のメモ（日本語）</h3>
      <p class="note" style="margin:0">例：${esc(t.hint)}。メモにないことは台本に入りません（AI が話を作らないようにしています）。</p>
      <textarea id="story-memo" class="textin" rows="6" maxlength="800" placeholder="${esc(t.hint)}" ${busy ? "disabled" : ""}>${esc(story.memo)}</textarea>
      <div class="row"><button class="btn primary" id="story-make" ${busy ? "disabled" : ""}>${busy === "script" ? '<span class="spin" aria-hidden="true"></span>台本を作っています…' : script.length ? "台本を作り直す" : "台本を作る"}</button>
        <button class="btn" id="story-memo-save" ${busy ? "disabled" : ""}>メモだけ保存</button></div></article>`;
  const scriptCard = script.length ? `<article class="card" style="gap:8px">
      <div class="row between"><h3 style="margin:0">② 台本（${script.length}文）</h3><button class="linkbtn" id="story-ja">${story.showJa ? "訳を隠す" : "訳を見る"}</button></div>
      <div class="row"><button class="btn" id="story-play">${SPK}全部聞く</button><button class="btn" id="story-play-slow">${SLOW}ゆっくり</button></div>
      <div class="list">${script.map((s) => `<div class="li"><button class="iconbtn" data-say="${esc(s.en)}" aria-label="読み上げ">${SPK}</button><div class="grow"><div class="s">${esc(s.en)}</div>${story.showJa && s.ja ? `<div class="m">${esc(s.ja)}</div>` : ""}</div></div>`).join("")}</div>
      <button class="btn ${inShadow < script.length ? "primary" : ""}" id="story-shadow" ${busy || inShadow >= script.length ? "disabled" : ""}>${busy === "phrase" ? "入れています…" : inShadow >= script.length ? "✓ すべてシャドーイングに入っています" : `シャドーイングに入れる（${script.length - inShadow}文）`}</button>
      <p class="note" style="margin:0">シャドーイングで何日か練習して、台本を見なくても言えそうになったら ③ に進みます。</p>
      ${story.editing ? "" : `<details><summary class="note">メモを見る・台本を作り直す</summary><div style="margin-top:6px">${memoCard}</div></details>`}
    </article>` : "";
  const speakCard = script.length ? `<article class="card" style="gap:8px">
      <h3 style="margin:0">③ 台本なしで話す</h3>
      <p class="note" style="margin:0">相手の問いかけを聞いて、台本を見ずに答えます（最大${STORY_MAX_SEC}秒）。台本どおりでなくても、自分の言葉で同じ内容が言えれば十分です。</p>
      <div class="row"><button class="btn" data-say="${esc(t.cue)}">${SPK}問いかけを聞く</button>
        ${r.keys && r.keys.length ? `<button class="linkbtn" id="story-keys">${story.showKeys ? "手がかりを隠す" : "手がかりを見る"}</button>` : ""}</div>
      ${story.showKeys && r.keys ? `<p class="note targets" style="margin:0">手がかり：${r.keys.map((k) => `<b>${esc(k)}</b>`).join(" / ")}</p>` : ""}
      ${listening ? listenBtn("story-rec", `話し終わったら「■ 話し終わった」を押してください（${STORY_MAX_SEC}秒で自動で止まります）`).replace("（5秒黙ると自動でも止まります）", "")
        : `<button class="btn primary" id="story-rec" ${busy ? "disabled" : ""}>${busy === "check" ? '<span class="spin" aria-hidden="true"></span>台本と比べています…' : `${MIC}話す`}</button>`}
      ${listening ? `<div class="meter" role="img" aria-label="マイクの音量。縦線を超えれば十分です"><i id="mic-level"></i></div><p class="note" id="mic-label" style="margin:-8px 0 0">マイクを準備しています…</p>` : ""}
    </article>` : "";
  const tries = (r.tries || []).slice(0, 5);
  v.innerHTML = `<div style="display:flex;flex-direction:column;gap:12px">
    <article class="card" style="gap:6px"><div class="row between"><span class="chip">${esc(t.emoji)} ${esc(t.title)}</span><button class="linkbtn" id="story-back">戻る</button></div>
      <p class="note" style="margin:0">問いかけ：${esc(t.cue)}</p></article>
    ${story.result ? storyResultHTML(t, story.result) : ""}
    ${script.length ? "" : memoCard}
    ${scriptCard}
    ${speakCard}
    ${tries.length ? `<article class="card" style="gap:4px"><h3 style="margin:0">これまでの記録</h3>${tries.map((x) => `<p class="note" style="margin:0">${S.ymd(Date.parse(x.at))}　${(STORY_GRADE[x.grade] || STORY_GRADE.ok)[0]}　${x.seconds || 0}秒・${x.words}語${x.missed && x.missed.length ? `　言えなかった ${x.missed.length}点` : ""}</p>`).join("")}</article>` : ""}
  </div>`;
  const on = (id, fn) => { if ($(id)) $(id).onclick = fn; };
  on("story-back", () => { if (story.listening || story.busy) return; stopStoryPlay(); stopAudio(); story = null; renderTalk(); });
  on("story-make", storyMakeScript);
  on("story-memo-save", storySaveMemo);
  if ($("story-memo")) $("story-memo").oninput = (e) => { story.memo = e.target.value; };
  on("story-ja", () => { story.showJa = !story.showJa; renderTalk(); });
  on("story-keys", () => { story.showKeys = !story.showKeys; renderTalk(); });
  on("story-play", () => storyPlayAll(0.9));
  on("story-play-slow", () => storyPlayAll(0.7));
  on("story-shadow", storyToShadow);
  on("story-mine", () => playMine(story.pcm));
  on("story-rec", () => (story.listening ? listenStop && listenStop() : storySpeak()));
}

/* ================= フレーズ帳（Phase 2b） =================
   会話の振り返り（覚えたいフレーズ・言い換え）、場面の「使えるフレーズ」、日本語ヒントから保存する。
   保存した表現はシャドーイングの会話文として出題する（間隔反復と発音評価をそのまま使う） */
let pbOpen = false; // フレーズ帳の開閉（描き直しても保つ）
const normEn = (t) => String(t || "").toLowerCase().replace(/[^a-z0-9 ]/g, " ").replace(/\s+/g, " ").trim();
function phraseToSentence(p) {
  return { id: p.id, text: p.text, ja: p.ja || "", before: p.before || "", scene: p.scene || "フレーズ帳", category: "conversation", focus: [], source: "フレーズ帳", order: -1, phrase: true };
}
const isSaved = (en) => data.phrases.some((p) => normEn(p.text) === normEn(en));
/* 訳のないフレーズ（以前「もっと自然な言い方」から保存したものなど）に、AI で訳を付けて保存する。
   1件につき1回だけ呼ぶ（失敗したらこの画面を開き直すまで呼ばない） */
const jaPending = new Set(), jaTried = new Set();
async function ensureJa(s) {
  if (!s || s.ja || !s.phrase || jaPending.has(s.id) || jaTried.has(s.id)) return;
  jaPending.add(s.id); jaTried.add(s.id);
  try {
    const r = await api(`phrase/${encodeURIComponent(s.id)}`, { method: "PATCH", body: JSON.stringify({ action: "translate" }) });
    const ja = r && r.item && r.item.ja;
    if (ja) {
      s.ja = ja;
      const p = data.phrases.find((x) => x.id === s.id); if (p) p.ja = ja;
      for (const x of data.sentences) if (x.id === s.id) x.ja = ja;
    }
  } catch (e) {
    showBanner(e.status === 429 ? "今日の訳の作成は上限に達しました。明日もう一度開いてください。" : e.status === 503 ? "AI の設定がないため、訳を作れません。" : "訳を作れませんでした。");
  }
  jaPending.delete(s.id);
  if (sCur === s) renderShadow();
}
function saveBtn(en, ja, from, before = "", scene = "") {
  if (!en) return "";
  return isSaved(en)
    ? `<span class="note saved">✓ 保存済み</span>`
    : `<button class="linkbtn save-ph" data-phrase="${esc(en)}" data-ja="${esc(ja || "")}" data-before="${esc(before)}" data-from="${from}"${scene ? ` data-scene="${esc(scene)}"` : ""}>＋保存</button>`;
}
/* 会話の道具（v0.23.0）：聞き返す・確かめる・考える時間を作る・つなぐ・相づち・締める。
   「…」を含む表現（So you mean ...? など）は型なので、保存せず読み上げだけにする */
const TOOLS_SCENE = "会話の道具";
function toolsListHTML() {
  return Object.entries(S.TOOL_KINDS).map(([k, label]) => `<h3 class="scene-group">${esc(label)}</h3><div class="list">${S.CONV_TOOLS.filter((t) => t.kind === k).map((t) => {
    const say = t.en.replace(/\s*\.\.\.\s*/g, " ").replace(/\s+([?,.])/g, "$1").trim();
    return `<div class="li"><button class="iconbtn" data-say="${esc(say)}" aria-label="読み上げ">${SPK}</button><div class="grow"><div class="s">${esc(t.en)}</div><div class="m">${esc(t.ja)}</div></div>${t.en.includes("...") ? "" : saveBtn(t.en, t.ja, "tools", "", TOOLS_SCENE)}</div>`;
  }).join("")}</div>`).join("");
}
/* フレーズ帳に1件保存し、今日のシャドーイングの最後に足す。同じ表現がすでにあれば、それを返す */
async function addPhrase(body) {
  const r = await api("phrase", { method: "POST", body: JSON.stringify(body) });
  if (r && r.item && !data.phrases.some((p) => p.id === r.item.id)) {
    data.phrases.push(r.item);
    const s = phraseToSentence(r.item);
    data.sentences.push(s);
    if (!data.cards.sentence[s.id]) { if (sCur) sQueue.push(s); else sCur = s; } // 今日のシャドーイングの最後に足す
  }
  return r && r.item;
}
async function savePhrase(btn) {
  btn.disabled = true;
  try {
    const sc = btn.dataset.scene ? { title: btn.dataset.scene, id: btn.dataset.sceneId || "tools" } : talk && talk.scene;
    await addPhrase({ text: btn.dataset.phrase, ja: btn.dataset.ja, before: btn.dataset.before || "", from: btn.dataset.from, scene: sc ? sc.title : "", sceneId: sc ? sc.id : "" });
    showBanner("フレーズ帳に保存しました。シャドーイングで練習できます。");
  } catch (e) {
    showBanner(e.status === 409 ? "フレーズ帳がいっぱいです（500件まで）。使わないものを削除してください。" : "保存できませんでした。もう一度試してください。");
  }
  renderTalk(); counts();
}
async function deletePhrase(id) {
  const p = data.phrases.find((x) => x.id === id); if (!p) return;
  if (!confirm(`「${p.text}」をフレーズ帳から削除しますか？（練習の記録も消えます）`)) return;
  try {
    await api("phrase/" + encodeURIComponent(id), { method: "DELETE" });
    data.phrases = data.phrases.filter((x) => x.id !== id);
    data.sentences = data.sentences.filter((x) => x.id !== id);
    sQueue = sQueue.filter((x) => x.id !== id);
    if (sCur && sCur.id === id) { sCur = sQueue.shift() || null; sResult = null; resetBest(); }
    delete data.cards.sentence[id];
  } catch (e) { showBanner("削除できませんでした。もう一度試してください。"); }
  renderTalk(); counts();
}
/* フレーズ帳の英文・訳を直す（v0.36.0）。フレーズ帳の一覧と、シャドーイングでそのフレーズが出たときに開く。
   練習の記録はそのまま残す。つなぎ言葉（uh・um など）は API 側で取り除く */
let phEditId = "";
function openPhraseEdit(id) {
  const p = data.phrases.find((x) => x.id === id); if (!p) return;
  phEditId = id;
  $("ph-edit-text").value = p.text; $("ph-edit-ja").value = p.ja || "";
  $("ph-edit-err").hidden = true; $("ph-edit-save").disabled = false;
  $("ph-edit").showModal();
}
$("ph-edit-form").addEventListener("submit", async (e) => {
  if (e.submitter && e.submitter.value !== "save") return; // やめる → そのまま閉じる
  e.preventDefault();
  const err = (t) => { $("ph-edit-err").textContent = t; $("ph-edit-err").hidden = false; };
  const text = $("ph-edit-text").value.trim(), ja = $("ph-edit-ja").value.trim();
  const n = text.split(/\s+/).filter(Boolean).length;
  if (!/[a-z]/i.test(text) || /[぀-ヿ一-鿿]/.test(text)) return err("英文を入力してください。");
  if (n < 2 || n > 30) return err("英文は2〜30語にしてください。");
  if (ja && !/[぀-ヿ一-鿿]/.test(ja)) return err("訳は日本語で入力してください（空でもかまいません）。");
  const save = $("ph-edit-save"); save.disabled = true;
  try {
    const r = await api("phrase/" + encodeURIComponent(phEditId), { method: "PATCH", body: JSON.stringify({ action: "edit", text, ja }) });
    const item = r && r.item; if (!item) throw new Error("no item");
    const p = data.phrases.find((x) => x.id === item.id); if (p) Object.assign(p, item);
    const curChanged = sCur && sCur.id === item.id && sCur.text !== item.text;
    for (const x of [...data.sentences, ...sQueue, sCur]) if (x && x.id === item.id) { x.text = item.text; x.ja = item.ja || ""; }
    if (curChanged) { sResult = null; resetBest(); } // 前の英文の結果は消す（練習の記録は残す）
    $("ph-edit").close();
    showBanner("フレーズを直しました。");
  } catch (e2) {
    save.disabled = false;
    return err(e2.status === 409 ? "同じ英文がすでにフレーズ帳にあります。" : e2.status === 400 ? "英文を確かめてください（2〜30語、英語だけ）。" : "保存できませんでした。もう一度試してください。");
  }
  renderTalk(); if (currentTab() === "shadow") renderShadow(); counts();
});
function phrasebookHTML() {
  const ps = data.phrases || [];
  const scenesOf = [...new Set(ps.map((p) => p.scene || "フレーズ帳"))];
  return `<details class="card phrasebook" id="phrasebook" ${pbOpen ? "open" : ""}><summary><b>📒 フレーズ帳</b> <span class="note">${ps.length} 件</span></summary>
    ${ps.length ? scenesOf.map((g) => `<h3 class="scene-group">${esc(g)}</h3><div class="list">${ps.filter((p) => (p.scene || "フレーズ帳") === g).slice().reverse().map((p) => {
      const c = data.cards.sentence[p.id];
      return `<div class="li"><button class="iconbtn" data-say="${esc(p.text)}" aria-label="読み上げ">${SPK}</button>
        <div class="grow"><div class="s">${esc(p.text)}</div>${p.ja ? `<div class="m">${esc(p.ja)}</div>` : ""}<div class="m">${c ? (c.best != null ? `最高 ${c.best} 点・` : "") + "次回 " + S.ymd(c.due) : "まだ練習していません"}</div></div>
        <button class="linkbtn" data-edit-phrase="${esc(p.id)}" aria-label="直す">直す</button><button class="linkbtn" data-del-phrase="${esc(p.id)}" aria-label="削除">削除</button></div>`; }).join("")}</div>`).join("")
      : `<p class="note" style="margin:8px 0 0">会話の振り返りや「使えるフレーズ」の「＋保存」で、ここに集まります。保存した表現はシャドーイングにも出てきます。</p>`}
  </details>`;
}

/* ================= 瞬間作文（Phase 3a） =================
   日本語を見て、英語を声に出す（タイピングも可）→ 判定 → お手本と自然な言い方。独自の間隔反復で出題する。
   出題：単語帳で覚えた単語の例文、練習したシャドーイングの文、フレーズ帳（訳があるもの） */
let comp = null; // { queue, cur, state: ask|listening|typing|judging|result, answer, result, done, retried:Set }
const COMPOSE_GRADE = { correct: "good", ok: "hard", wrong: "again" };
function composeItems() {
  const out = [];
  for (const w of data.words) if (data.cards.word[w.id] && w.example && w.translation)
    out.push({ id: "w-" + w.id, cat: "word", ja: w.translation, en: w.example, target: w.word, label: "単語の例文", order: w.order || 0 });
  for (const x of data.sentences) if (data.cards.sentence[x.id] && x.ja && x.text)
    out.push({ id: (x.phrase ? "p-" : "s-") + x.id, cat: "sentence", ja: x.ja, en: x.text, target: "", label: x.phrase ? "フレーズ帳" : "シャドーイングの文", order: x.phrase ? -1 : 0 });
  return out;
}
/* 今週のまとめ：直近7日に覚え始めた（初めて答えた）単語・フレーズ・文から10問。足りなければ覚えたものから補う。
   いつ覚え始めたかはカードの first、なければ教材の追加日（added）で判断する */
function weeklyItems() {
  const since = S.ymd(Date.now() - 7 * S.DAY);
  const recentOf = (card, added) => ((card && card.first) || added || "") >= since;
  const phraseAdded = Object.fromEntries(data.phrases.map((p) => [p.id, p.added]));
  const isRecent = (it) => {
    const raw = it.id.slice(2);
    if (it.id.startsWith("w-")) { const w = data.words.find((x) => x.id === raw); return recentOf(data.cards.word[raw], w && w.added); }
    const x = data.sentences.find((y) => y.id === raw);
    return recentOf(data.cards.sentence[raw], (x && x.added) || phraseAdded[raw]);
  };
  const all = composeItems();
  return [...shuffle(all.filter(isRecent)), ...shuffle(all.filter((x) => !isRecent(x)))].slice(0, 10);
}
function saveWeekly() {
  const t = comp.tally, w = (st().weekly = st().weekly || {});
  w[S.weekStart()] = { n: comp.done, correct: t.correct || 0, ok: t.ok || 0, wrong: t.wrong || 0, at: new Date().toISOString() };
  for (const k of Object.keys(w).sort().slice(0, -12)) delete w[k];
  saveSettings();
}
const composeQueue = () => S.buildQueue(composeItems(), data.cards.compose, st().composeLog, st().composePerDay, "cat", "word", "sentence");
function startCompose(items = null, mode = "daily") {
  const q = items || composeQueue();
  comp = { mode, queue: q.slice(1), cur: q[0] || null, state: "ask", answer: "", result: null, done: 0, retried: new Set(), tally: {} };
  showBanner(""); renderCompose();
}
function renderCompose() {
  const v = $("view-quiz");
  if (!comp) return renderQuizMenu();
  const it = comp.cur;
  if (!it) {
    const wk = comp.mode === "weekly", t = comp.tally;
    if (wk && comp.done && !comp.saved) { comp.saved = true; saveWeekly(); }
    v.innerHTML = `<article class="card"><h2 style="margin:0;font-size:18px">${wk ? "今週のまとめは終わりです" : "今日の瞬間作文は終わりです"}</h2>
      <p class="note" style="margin:0">${comp.done ? `${comp.done}問に答えました（◎ ${t.correct || 0}・○ ${t.ok || 0}・✕ ${t.wrong || 0}）。` : wk ? "出題できる問題がありません。単語帳やシャドーイングで覚えると出題できます。" : "今日出せる問題がありません。単語帳やシャドーイングで覚えた文から出題します。"}</p>
      ${wk && t.wrong ? `<p class="note" style="margin:0">✕ だった問題は、明日の瞬間作文で出てきます。</p>` : ""}
      <button class="btn" id="cp-menu">練習のメニューへ</button></article>`;
    $("cp-menu").onclick = () => { comp = null; renderQuizMenu(); };
    return;
  }
  const c = data.cards.compose[it.id], r = comp.result;
  const MARK = { correct: ["ok", "◎ 正解"], ok: ["mid", "○ 通じる"], wrong: ["ng", "✕ もう一度"] };
  let h = `<article class="card compose" aria-live="polite">
    <div class="row between"><span class="chip">${comp.mode === "weekly" ? "📅 今週のまとめ" : "🗣️ 瞬間作文 · " + (c ? "復習" : "新規")} · ${esc(it.label)}</span><span class="note">残り ${comp.queue.length + 1}</span></div>
    <p class="note" style="margin:0">英語で言うと？</p>
    <p class="cue">${esc(it.ja)}</p>
    ${it.target ? `<p class="note targets" style="margin:0">使う表現：<b>${esc(it.target)}</b></p>` : ""}`;
  if (comp.state === "ask") {
    h += `<button class="btn primary" id="cp-rec">${MIC}英語で言う</button>
      <div class="row"><button class="btn" id="cp-type" style="width:auto;flex:1">⌨ 入力する</button><button class="btn" id="cp-skip" style="width:auto;flex:1">わからない</button></div>
      <div class="row" style="gap:12px">${gainSelectHTML("gain-sel-comp")}</div>`;
  } else if (comp.state === "listening") {
    h += `${listenBtn("cp-stop")}
      <div class="meter" role="img" aria-label="マイクの音量。縦線を超えれば十分です"><i id="mic-level"></i></div><p class="note" id="mic-label" style="margin:-8px 0 0">マイクを準備しています…</p>`;
  } else if (comp.state === "typing") {
    h += `<textarea id="cp-input" class="textin" rows="3" placeholder="英語で入力" maxlength="400" autocapitalize="sentences">${esc(comp.answer)}</textarea>
      <div class="row"><button class="btn primary" id="cp-check" style="width:auto;flex:1">判定する</button><button class="btn" id="cp-back">声で答える</button></div>`;
  } else if (comp.state === "judging") {
    h += `<p class="note" style="margin:0">あなた：${esc(comp.answer)}</p><p class="note">判定しています…</p>`;
  } else if (comp.state === "self") {
    h += `<p class="note" style="margin:0">あなた：${esc(comp.answer || "（答えなし）")}</p>
      <div class="li"><button class="iconbtn" data-say="${esc(it.en)}" aria-label="読み上げ">${SPK}</button><div class="grow"><div class="m">お手本</div><div class="s">${esc(it.en)}</div></div></div>
      <p class="note" style="margin:0">AI で判定できなかったので、自分で判定してください。</p>
      <div class="row"><button class="btn" data-cp-self="correct" style="width:auto;flex:1">◎ 言えた</button><button class="btn" data-cp-self="ok" style="width:auto;flex:1">○ 惜しい</button><button class="btn" data-cp-self="wrong" style="width:auto;flex:1">✕ 言えなかった</button></div>`;
  } else if (r) {
    const [cls, label] = MARK[r.grade];
    h += `<div class="verdict ${cls}" role="status"><b>${label}</b>${r.note ? `<span>${esc(r.note)}</span>` : ""}</div>
      ${comp.answer ? `<p class="note" style="margin:0">あなた：${esc(comp.answer)}</p>` : ""}
      <div class="list">
        <div class="li"><button class="iconbtn" data-say="${esc(it.en)}" aria-label="読み上げ">${SPK}</button><div class="grow"><div class="m">お手本</div><div class="s">${esc(it.en)}</div></div></div>
        ${r.better && normEn(r.better) !== normEn(it.en) && normEn(r.better) !== normEn(comp.answer) ? `<div class="li"><button class="iconbtn" data-say="${esc(r.better)}" aria-label="読み上げ">${SPK}</button><div class="grow"><div class="m">あなたの答えを自然にすると</div><div class="s">${esc(r.better)}</div></div></div>` : ""}
      </div>
      <button class="btn primary" id="cp-next">次へ</button>`;
  }
  h += `</article>`;
  v.innerHTML = h;
  if ($("cp-rec")) $("cp-rec").onclick = composeListen;
  if ($("cp-stop")) $("cp-stop").onclick = () => listenStop && listenStop();
  if ($("cp-type")) $("cp-type").onclick = () => { comp.state = "typing"; renderCompose(); $("cp-input").focus(); };
  if ($("cp-back")) $("cp-back").onclick = () => { comp.state = "ask"; renderCompose(); };
  if ($("cp-skip")) $("cp-skip").onclick = () => { comp.answer = ""; comp.result = { grade: "wrong", better: "", note: "" }; comp.state = "result"; renderCompose(); say(it.en, 0.9); };
  if ($("cp-check")) $("cp-check").onclick = () => { const t = $("cp-input").value.trim(); if (t) composeJudge(t); };
  if ($("cp-next")) $("cp-next").onclick = composeNext;
  bindGainSelect("gain-sel-comp", renderCompose);
  v.querySelectorAll("[data-cp-self]").forEach((b) => (b.onclick = () => { comp.result = { grade: b.dataset.cpSelf, better: "", note: "" }; comp.state = "result"; renderCompose(); }));
}
async function composeListen() {
  if (!comp || micBusy()) return;
  if (!window.SpeechSDK) { showBanner("音声認識の部品を読み込めていません。ページを開き直してください。"); return; }
  stopAudio(); unlockAudio();
  if (!audioCtx) { showBanner("このブラウザでは録音できません。入力で答えてください。"); return; }
  comp.state = "listening"; renderCompose(); showBanner("");
  const text = await listenText(() => comp && renderCompose());
  if (!comp) return;
  if (!text) { comp.state = "ask"; renderCompose(); return; }
  composeJudge(text);
}
async function composeJudge(answer) {
  const it = comp.cur;
  comp.answer = answer; comp.state = "judging"; renderCompose();
  try {
    const r = await api("compose-judge", { method: "POST", body: JSON.stringify({ ja: it.ja, model: it.en, answer, target: it.target }) });
    if (!comp || comp.cur !== it) return;
    comp.result = r; comp.state = "result";
    renderCompose();
    say(it.en, 0.9); // 答え合わせとしてお手本を聞く
  } catch (e) {
    if (!comp) return;
    if (e.status === 429) showBanner("今日の AI 判定の上限に達しました。自分で判定してください。");
    comp.state = "self"; renderCompose();
  }
}
function composeNext() {
  const it = comp.cur, r = comp.result;
  if (it && r) {
    const prev = data.cards.compose[it.id];
    const g = COMPOSE_GRADE[r.grade] || "again";
    // 今週のまとめでは、復習の時期が来ていない問題の予定を進めない（「もう一度」なら明日に前倒し）。新規の数にも数えない
    const weekly = comp.mode === "weekly", extra = weekly && prev && prev.due > Date.now();
    if (!extra) noteRetention("compose", prev, g);
    data.cards.compose[it.id] = extra ? (g === "again" ? S.applyTalkUse(prev, false) : { ...prev }) : S.nextState(prev, g);
    saveCard("compose", it.id);
    if (!prev && !weekly) { bumpLog("composeLog"); saveSettings(); }
    comp.tally[r.grade] = (comp.tally[r.grade] || 0) + 1;
    // その場での出し直しは1回だけ（2回目は明日）
    if (g === "again" && !weekly && !comp.retried.has(it.id)) { comp.retried.add(it.id); comp.queue.splice(Math.min(3, comp.queue.length), 0, it); }
    comp.done++;
  }
  comp.cur = comp.queue.shift() || null; comp.state = "ask"; comp.answer = ""; comp.result = null;
  renderCompose();
}

/* ================= ディクテーション（Phase 3b） =================
   練習したシャドーイングの文（フレーズ帳を含む）を聞いて書き取る。単語ごとに比べて、抜けた語・違う語に色を付ける。
   AI は使わない（読み上げは端末に保存した音声）。独自の間隔反復で、新規は1日3問 */
let dict = null; // { queue, cur, state: ask|result, answer, diff, done, retried:Set }
function dictItems() {
  return data.sentences.filter((x) => data.cards.sentence[x.id] && x.text)
    .map((x) => ({ id: x.id, en: x.text, ja: x.ja || "", scene: x.scene || "", cat: x.category === "conference" ? "conference" : "conversation", order: x.order || 0 }));
}
const dictQueue = () => S.buildQueue(dictItems(), data.cards.dict, st().dictLog, st().dictPerDay, "cat", "conference", "conversation");
function startDict() {
  const q = dictQueue();
  dict = { queue: q.slice(1), cur: q[0] || null, state: "ask", answer: "", diff: null, done: 0, retried: new Set() };
  showBanner(""); renderDict();
  if (dict.cur) say(dict.cur.en, 0.9);
}
function renderDict() {
  const v = $("view-quiz");
  if (!dict) return renderQuizMenu();
  const it = dict.cur;
  if (!it) {
    v.innerHTML = `<article class="card"><h2 style="margin:0;font-size:18px">今日のディクテーションは終わりです</h2>
      <p class="note" style="margin:0">${dict.done ? dict.done + "問に答えました。" : "今日出せる問題がありません。シャドーイングで練習した文から出題します。"}</p>
      <button class="btn" id="dc-menu">練習のメニューへ</button></article>`;
    $("dc-menu").onclick = () => { dict = null; renderQuizMenu(); };
    return;
  }
  const c = data.cards.dict[it.id], d = dict.diff;
  const words = S.dictTokens(it.en).length;
  let h = `<article class="card dict" aria-live="polite">
    <div class="row between"><span class="chip">🎧 ディクテーション · ${c ? "復習" : "新規"} · ${esc(it.scene)}</span><span class="note">残り ${dict.queue.length + 1}</span></div>
    <p class="note" style="margin:0">聞こえた英文を書き取ってください（${words}語）。</p>
    <div class="row"><button class="btn" data-say="${esc(it.en)}" id="dc-play">${SPK}もう一度聞く</button><button class="btn" data-say="${esc(it.en)}" data-rate="0.7">${SLOW}ゆっくり</button><button class="btn" data-say="${esc(it.en)}" data-rate="0.5">${SLOW}さらにゆっくり</button></div>`;
  if (dict.state === "ask") {
    h += `<textarea id="dc-input" class="textin" rows="3" placeholder="英語で入力" maxlength="400" autocapitalize="sentences" autocomplete="off" autocorrect="off" spellcheck="false">${esc(dict.answer)}</textarea>
      <div class="row"><button class="btn primary" id="dc-check" style="width:auto;flex:1">答え合わせ</button><button class="btn" id="dc-skip">わからない</button></div>`;
  } else {
    const grade = S.dictationGrade(d.score);
    const [cls, label] = grade === "good" ? ["ok", "◎ 全部書けた"] : grade === "hard" ? ["mid", "○ あと少し"] : ["ng", "✕ もう一度"];
    h += `<div class="verdict ${cls}" role="status"><b>${label}（${d.score}点）</b><span>${d.okCount} / ${d.total} 語${d.extra.length ? `、余分な語 ${d.extra.length}` : ""}</span></div>
      <div><p class="note" style="margin:0 0 4px">お手本（赤は書けなかった語）</p><p class="sent dictans">${d.model.map((x) => `<span class="${x.ok ? "dk" : "dm"}">${esc(x.w)}</span>`).join(" ")}</p>
      <p class="note" style="margin:4px 0 0">${esc(it.en)}${it.ja ? "　" + esc(it.ja) : ""}</p></div>
      ${dict.answer ? `<p class="note" style="margin:0">あなた：${esc(dict.answer)}${d.extra.length ? `<br>余分な語：${d.extra.map(esc).join(", ")}` : ""}</p>` : ""}
      <button class="btn primary" id="dc-next">次へ</button>`;
  }
  h += `</article>`;
  v.innerHTML = h;
  if ($("dc-check")) $("dc-check").onclick = () => { const t = $("dc-input").value.trim(); if (t) dictCheck(t); };
  if ($("dc-input")) $("dc-input").oninput = (e) => { dict.answer = e.target.value; };
  if ($("dc-skip")) $("dc-skip").onclick = () => dictCheck("");
  if ($("dc-next")) $("dc-next").onclick = dictNext;
}
function dictCheck(answer) {
  dict.answer = answer; dict.diff = S.dictationDiff(answer, dict.cur.en); dict.state = "result";
  renderDict();
}
function dictNext() {
  const it = dict.cur;
  const prev = data.cards.dict[it.id];
  const g = S.dictationGrade(dict.diff.score);
  noteRetention("dict", prev, g);
  data.cards.dict[it.id] = S.nextState(prev, g);
  saveCard("dict", it.id);
  if (!prev) { bumpLog("dictLog"); saveSettings(); }
  if (g === "again" && !dict.retried.has(it.id)) { dict.retried.add(it.id); dict.queue.splice(Math.min(3, dict.queue.length), 0, it); }
  dict.done++;
  dict.cur = dict.queue.shift() || null; dict.state = "ask"; dict.answer = ""; dict.diff = null;
  renderDict();
  if (dict.cur) say(dict.cur.en, 0.9); // 次の問題をすぐ聞く（タップの中なので iPhone でも鳴る）
}

/* ================= 苦手な音（Phase 3c） =================
   直近2か月のシャドーイングの発音記録から、音ごとの平均点を出し、低い音の上位3つを示す。
   コツ・つまずいた単語（ゆっくり聞く）・その音を含む文を今日のシャドーイングの先頭に足す練習 */
let sounds = null; // { loading, list, total, error }
const ymKey = (d) => `${d.getUTCFullYear()}${String(d.getUTCMonth() + 1).padStart(2, "0")}`; // サーバーの記録は UTC の月で区切る
async function startSounds() {
  sounds = { loading: true }; renderSounds();
  try {
    const now = new Date(), prev = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1));
    const [a, b] = await Promise.all([api("attempts?month=" + ymKey(now)), api("attempts?month=" + ymKey(prev))]);
    const rows = [...(a || []), ...(b || [])];
    sounds = { list: S.weakSounds(rows, { minCount: 5, top: 3 }), total: rows.length };
  } catch (e) { sounds = { error: true, list: [], total: 0 }; }
  renderSounds();
}
function renderSounds() {
  const v = $("view-quiz");
  if (!sounds) return renderQuizMenu();
  const back = `<button class="btn" id="sd-menu">練習のメニューへ</button>`;
  if (sounds.loading) { v.innerHTML = emptyCard("発音の記録を集計しています", ""); return; }
  const known = new Set(data.sentences.map((x) => x.id));
  let h = `<div style="display:flex;flex-direction:column;gap:12px">
    <article class="card" style="gap:6px"><h2 style="margin:0;font-size:18px">🔤 苦手な音</h2>
      <p class="note" style="margin:0">直近2か月のシャドーイングの記録（${sounds.total}回の録音）から、平均点の低い音を出しています。5回以上出てきた音だけが対象です。</p></article>${sounds.list.length ? `<div class="mo-sticky">${mouthHTML()}</div>` : ""}`;
  if (sounds.error) h += emptyCard("記録を読み込めませんでした", "時間をおいてもう一度開いてください。");
  else if (!sounds.list.length) h += emptyCard("まだ記録が足りません", "シャドーイングで録音を続けると、音ごとの点数が集まります。");
  sounds.list.forEach((x, i) => {
    const sents = x.sentenceIds.filter((id) => known.has(id));
    h += `<article class="card sound">
      <div class="row between"><span class="ipa big">/${esc(x.ph)}/</span><span class="chip ${x.avg < 60 ? "ng" : x.avg < 80 ? "mid" : ""}">平均 ${x.avg}点・${x.n}回</span></div>
      <p style="margin:0">${esc(x.tip)}</p>
      ${guideHTML(x.guide, { ph: S.normPh(x.ph) })}
      <div><p class="note" style="margin:0 0 4px">つまずいた単語（押すとゆっくり読み上げ）</p>
        <div class="row">${x.words.map((w) => `<button class="btn sm" data-say="${esc(w.w)}" data-rate="0.55">${SLOW}${esc(w.w)} <span class="note">${w.avg}点</span></button>`).join("")}</div></div>
      ${sents.length ? `<button class="btn primary" data-sound-practice="${i}">この音を含む文をシャドーイングで練習（${Math.min(5, sents.length)}文）</button>` : ""}
    </article>`;
  });
  h += back + `</div>`;
  v.innerHTML = h;
  $("sd-menu").onclick = () => { sounds = null; renderQuizMenu(); };
  v.querySelectorAll("[data-sound-practice]").forEach((b) => (b.onclick = () => practiceSound(sounds.list[+b.dataset.soundPractice])));
}
/* その音を含む文（最大5文）を、今日のシャドーイングの先頭に入れて、シャドーイングを開く */
function practiceSound(x) {
  const pick = x.sentenceIds.map((id) => data.sentences.find((y) => y.id === id)).filter(Boolean).slice(0, 5);
  if (!pick.length) return;
  const ids = new Set(pick.map((y) => y.id));
  pick.forEach((y) => sExtra.add(y.id));
  const rest = sQueue.filter((y) => !ids.has(y.id));
  if (sCur && !ids.has(sCur.id) && !sResult) rest.unshift(sCur); // 練習中でなければ、今の文は後ろに回す
  sQueue = [...pick, ...rest];
  if (!sCur || !sResult) { sCur = sQueue.shift(); resetBest(); openWord = -1; }
  showBanner(`苦手な音 /${x.ph}/ を含む文を ${pick.length} 文、今日のシャドーイングの先頭に入れました。`);
  tab("shadow");
}

/* ================= クイズ ================= */
let quiz = null;
const MODES = {
  meaning: { t: "意味を答える", d: "英単語を見て日本語で入力。AIが判定します" },
  synonym: { t: "類義語を選ぶ", d: "4つの中から近い意味の語を選ぶ" },
  stress: { t: "強く読む位置", d: "音節の中から強勢の位置をタップ" },
  listen: { t: "聞き取り", d: "音声を聞いて英単語をつづる" },
};
const shuffle = (a) => { a = a.slice(); for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };
const sylls = (w) => String(w.stress || "").split(/[- ]/).filter(Boolean);
const stressIdx = (w) => sylls(w).findIndex((p) => /[A-Z]/.test(p) && p === p.toUpperCase());

function renderQuizMenu() {
  quiz = null;
  const v = $("view-quiz");
  if (!loaded) { v.innerHTML = emptyCard("読み込んでいます", ""); return; }
  const studied = data.words.filter((w) => data.cards.word[w.id]).length;
  const q = st().quiz || { total: 0, correct: 0 };
  const cq = composeQueue(), dq = dictQueue();
  const wres = (st().weekly || {})[S.weekStart()], wn = Math.min(10, composeItems().length);
  const ret = S.retentionSummary(st().retention || {}, 4);
  const KIND = { word: "単語", sentence: "シャドーイング", compose: "瞬間作文", dict: "ディクテーション" };
  const tr = todayRings(), wl = tr.w.total - tr.w.done, sl = tr.s.total - tr.s.done;
  v.innerHTML = `<div style="display:flex;flex-direction:column;gap:12px">
    <div class="bigtwo">
      <button class="big-w" data-today-go="study"><span><b>単語</b><small>聞く・選ぶ・言う</small></span><span>${wl > 0 ? `<i>${wl}</i> 語残り` : "今日は済み"}</span></button>
      <button class="big-s" data-today-go="shadow"><span><b>シャドーイング</b><small>まねして話す</small></span><span>${sl > 0 ? `<i>${sl}</i> 文残り` : "今日は済み"}</span></button>
    </div>
    <h3 class="scene-group">時間があれば</h3>
    <button class="scene-btn" data-practice="weekly"${wn ? "" : " disabled"}><span class="scene-emoji" aria-hidden="true">📅</span>
      <span class="grow"><b>今週のまとめ</b><span class="note" style="display:block">${wres ? `今週は済み（◎ ${wres.correct}・○ ${wres.ok}・✕ ${wres.wrong}）。もう一度もできます` : wn ? `今週覚えた単語・フレーズ・文から${wn}問（日本語 → 英語）。週に1回どうぞ` : "単語帳やシャドーイングで覚えると出題できます"}</span></span></button>
    <h3 class="scene-group">思い出して使う</h3>
    <button class="scene-btn" data-practice="compose"><span class="scene-emoji" aria-hidden="true">🗣️</span>
      <span class="grow"><b>瞬間作文</b><span class="note" style="display:block">日本語を見て、英語で言う。今日 ${cq.length} 問（新規は1日${st().composePerDay}問まで）</span></span></button>
    <button class="scene-btn" data-practice="dict"><span class="scene-emoji" aria-hidden="true">🎧</span>
      <span class="grow"><b>ディクテーション</b><span class="note" style="display:block">聞いて、英文を書き取る。今日 ${dq.length} 問（新規は1日${st().dictPerDay}問まで）</span></span></button>
    <h3 class="scene-group">発音</h3>
    <button class="scene-btn" data-practice="sounds"><span class="scene-emoji" aria-hidden="true">🔤</span>
      <span class="grow"><b>苦手な音</b><span class="note" style="display:block">シャドーイングの記録から、点数の低い音とコツ、その音を含む文の練習</span></span></button>
    <h3 class="scene-group">単語クイズ</h3>
    ${data.words.length ? `<p class="prompt">${studied >= 4 ? `学習済みの${studied}語から出題します。` : "登録済みの全単語から出題します。"}1回10問です。</p>
    <div class="modes">
      <button class="mode all" data-mode="mix"><span class="t">おまかせ</span><span class="d">4種類をまぜて出題</span></button>
      ${Object.entries(MODES).map(([k, m]) => `<button class="mode" data-mode="${k}"><span class="t">${m.t}</span><span class="d">${m.d}</span></button>`).join("")}
    </div>` : `<p class="note" style="margin:0">まだ単語がありません。「設定」の「データ管理」から初期データを取り込んでください。</p>`}
    <article class="card retention" style="gap:6px">
      <div class="row between"><b>📈 定着率（直近4週）</b><span class="big">${ret.total.rate == null ? "—" : ret.total.rate + "%"}</span></div>
      <p class="note" style="margin:0">7日以上あけた復習で、覚えていた割合です。${ret.total.n ? `（${ret.total.n}回）` : "復習の間隔が7日を超えると集まり始めます。"}</p>
      ${ret.total.n ? `<div class="row" style="flex-wrap:wrap;gap:6px">${Object.entries(KIND).filter(([k]) => ret.kinds[k]).map(([k, l]) => `<span class="chip">${l} ${ret.kinds[k].rate}%（${ret.kinds[k].n}）</span>`).join("")}</div>` : ""}
    </article>
    ${q.total ? `<p class="note">これまでの正答率 ${Math.round((q.correct / q.total) * 100)}%（${q.total}問）</p>` : ""}
  </div>`;
}
function startQuiz(mode) {
  const pool0 = data.words.filter((w) => data.cards.word[w.id]);
  const pool = pool0.length >= 4 ? pool0 : data.words;
  const kinds = mode === "mix" ? Object.keys(MODES) : [mode];
  let picks = shuffle(pool); while (picks.length < 10) picks = picks.concat(shuffle(pool));
  const qs = [];
  for (let i = 0; i < 10; i++) {
    let k = kinds[i % kinds.length]; const w = picks[i];
    if (k === "stress" && (stressIdx(w) < 0 || sylls(w).length < 2)) k = "meaning";
    if (k === "synonym" && !(w.synonyms || []).length) k = "meaning";
    qs.push({ k, w });
  }
  quiz = { mode, qs: mode === "mix" ? shuffle(qs) : qs, i: 0, correct: 0, wrong: [], state: "ask", verdict: null, opts: null, picked: null };
  renderQuestion();
  if (quiz.qs[0].k === "listen") say(quiz.qs[0].w.word, 0.9);
}
function renderQuestion() {
  const v = $("view-quiz"), q = quiz.qs[quiz.i], w = q.w;
  const head = `<div class="qhead"><span>${MODES[q.k].t}</span><span>${quiz.i + 1} / ${quiz.qs.length}</span></div><div class="bar"><i style="width:${(quiz.i / quiz.qs.length) * 100}%"></i></div>`;
  const dis = quiz.state !== "ask" ? "disabled" : "";
  let body = "";
  if (q.k === "meaning") {
    body = `<p class="word">${esc(w.word)}</p><div class="row"><button class="btn" data-say="${esc(w.word)}">${SPK}発音</button></div>
      <p class="prompt">日本語で意味を入力してください。</p><input type="text" id="ans" autocomplete="off" placeholder="例：活用する" ${dis}>`;
  } else if (q.k === "synonym") {
    if (!quiz.opts) {
      const right = shuffle(w.synonyms)[0];
      const others = shuffle(data.words.filter((x) => x.id !== w.id).flatMap((x) => x.synonyms || []).filter((s) => !(w.synonyms || []).includes(s)));
      quiz.opts = { right, list: shuffle([right, ...[...new Set(others)].slice(0, 3)]) };
    }
    body = `<p class="word">${esc(w.word)}</p><p class="prompt">意味が近い語を選んでください。</p>
      <div class="opts">${quiz.opts.list.map((o) => { const c = quiz.state === "ask" ? "" : o === quiz.opts.right ? "ok" : o === quiz.picked ? "ng" : "";
        return `<button class="opt ${c}" data-pick="${esc(o)}" ${dis}>${esc(o)}</button>`; }).join("")}</div>`;
  } else if (q.k === "stress") {
    const ss = sylls(w), si = stressIdx(w);
    body = `<p class="word">${esc(w.word)}</p><p class="prompt">一番強く読む部分をタップしてください。</p>
      <div class="sylrow">${ss.map((s, i) => { const c = quiz.state === "ask" ? "" : i === si ? "ok" : i === quiz.picked ? "ng" : "";
        return `<button class="sylbtn ${c}" data-syl="${i}" ${dis}>${esc(s.toLowerCase())}</button>`; }).join("")}</div>`;
  } else {
    body = `<p class="prompt">音声を聞いて、聞こえた英単語を入力してください。</p>
      <div class="row"><button class="btn" data-say="${esc(w.word)}">${SPK}もう一度聞く</button><button class="btn" data-say="${esc(w.word)}" data-rate="0.55">${SLOW}ゆっくり</button></div>
      <input type="text" id="ans" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="英単語を入力" ${dis}>`;
  }
  let foot = "";
  if (quiz.state === "ask" && (q.k === "meaning" || q.k === "listen")) foot = `<button class="btn primary" id="submit">答え合わせ</button>`;
  else if (quiz.state === "judging") foot = `<div class="verdict"><b>判定しています</b></div>`;
  else if (quiz.state === "self") foot = `<div class="verdict"><b>正解：${esc(w.meaning)}</b><span>${esc(quiz.verdict.comment)}</span></div>
      <div class="grades" style="grid-template-columns:1fr 1fr"><button class="g-good" data-self="1"><span class="lbl">合っていた</span></button><button class="g-again" data-self="0"><span class="lbl">違った</span></button></div>`;
  else if (quiz.state === "done") {
    const vd = quiz.verdict;
    foot = `<div class="verdict ${vd.ok ? "ok" : "ng"}"><b>${vd.ok ? "正解" : "不正解"}</b>${vd.comment ? `<span>${esc(vd.comment)}</span>` : ""}
      <span class="note">${esc(w.word)} ／ ${esc(w.ipa)} ／ ${esc(w.meaning)}</span></div>
      <div class="row between"><button class="btn" data-say="${esc(w.word)}">${SPK}発音を確認</button><button class="fbbtn" data-fb="quiz">👎 判定・問題がおかしい</button></div>
      <button class="btn primary" id="next">${quiz.i + 1 < quiz.qs.length ? "次の問題" : "結果を見る"}</button>`;
  }
  v.innerHTML = `<div class="card">${head}${body}${foot}</div>`;
  const ans = $("ans");
  if (ans && quiz.state === "ask") {
    ans.addEventListener("keydown", (e) => { if (e.key === "Enter" && !e.isComposing) { e.preventDefault(); submitText(); } });
    if (q.k === "meaning") ans.focus({ preventScroll: true });
  }
  if ($("submit")) $("submit").onclick = submitText;
  if ($("next")) $("next").onclick = nextQuestion;
}
function finishAnswer(ok, comment) {
  const w = quiz.qs[quiz.i].w;
  quiz.verdict = { ok, comment }; quiz.state = "done";
  if (ok) quiz.correct++; else quiz.wrong.push(w);
  renderQuestion();
}
async function submitText() {
  const q = quiz.qs[quiz.i], w = q.w, val = ($("ans")?.value || "").trim();
  if (!val) { $("ans")?.focus(); return; }
  quiz.answer = val;
  if (q.k === "listen") {
    const norm = (s) => s.toLowerCase().replace(/[^a-z ]/g, " ").replace(/\s+/g, " ").trim();
    const ok = norm(val) === norm(w.word);
    say(w.word, 0.9);
    finishAnswer(ok, ok ? "" : `入力：${val}`);
    return;
  }
  quiz.state = "judging"; renderQuestion();
  try {
    const r = await api("judge", { method: "POST", body: JSON.stringify({ word: w.word, pos: w.pos, meaning: w.meaning, example: w.example, answer: val }) });
    finishAnswer(!!r.correct, r.comment || "");
  } catch (e) {
    quiz.state = "self"; quiz.verdict = { comment: `自動判定ができなかったので、自分で判定してください。あなたの答え：${val}` };
    renderQuestion();
  }
}
function nextQuestion() {
  quiz.i++; quiz.state = "ask"; quiz.verdict = null; quiz.opts = null; quiz.picked = null;
  if (quiz.i >= quiz.qs.length) return renderResult();
  renderQuestion();
  const q = quiz.qs[quiz.i]; if (q.k === "listen") say(q.w.word, 0.9);
}
function renderResult() {
  const t = S.startOfDay();
  const q = st().quiz || (st().quiz = { total: 0, correct: 0 });
  q.total += quiz.qs.length; q.correct += quiz.correct; saveSettings();
  const uniq = [...new Map(quiz.wrong.map((w) => [w.id, w])).values()];
  for (const w of uniq) if (data.cards.word[w.id]) { data.cards.word[w.id] = { ...data.cards.word[w.id], due: t }; saveCard("word", w.id); }
  if (uniq.length) { buildWordQueue(); renderStudy(); }
  $("view-quiz").innerHTML = `<div class="card"><span class="eyebrow">結果</span>
    <div class="score">${quiz.correct}<span style="font-size:24px;color:var(--muted)"> / ${quiz.qs.length}</span></div>
    ${uniq.length ? `<p class="prompt">間違えた単語は、今日の単語に復習として戻しました。</p>
      <div class="list">${uniq.map((w) => `<div class="li"><button class="iconbtn" data-say="${esc(w.word)}" aria-label="${esc(w.word)} の発音">${SPK}</button>
        <div class="grow"><div class="w">${esc(w.word)}</div><div class="m">${esc(w.meaning)} ・ ${esc(w.ipa)}</div></div></div>`).join("")}</div>` : `<p class="prompt">全問正解です。</p>`}
    <div class="row"><button class="btn" id="again-quiz">同じ種類でもう一度</button><button class="btn" id="menu-quiz">クイズの種類を選ぶ</button></div></div>`;
  const m = quiz.mode;
  $("again-quiz").onclick = () => startQuiz(m);
  $("menu-quiz").onclick = renderQuizMenu;
}

/* ================= 一覧と設定 ================= */
/* 一覧（v0.39.0）：検索・覚え具合・種類でしぼり込む。検索欄は描き直さない（日本語の変換中に入力が切れないように） */
const LIST_PAGE = 50;
let listMode = "words", listCat = "all", listStatus = "all", listQ = "", listMax = LIST_PAGE, listOpen = null;
const LIST_STATUS = { words: { weak: "苦手", learn: "学習中", done: "定着", new: "未学習" }, sentences: { weak: "苦手", learn: "あと少し", done: "良い", new: "未練習" } };
const LIST_CATS = { words: [["all", "すべての種類"], ["tech", "技術"], ["general", "一般"]], sentences: [["all", "すべての種類"], ["conference", "セッション"], ["conversation", "会話"]] };
function renderList() {
  const v = $("view-list");
  if (!$("list-q")) {
    v.innerHTML = `<div style="display:flex;flex-direction:column;gap:12px">
      <div class="seg big" role="group" aria-label="表示する記録" id="list-mode"></div>
      <div id="list-log" hidden></div>
      <div class="list-find">
        <input id="list-q" type="search" class="textin" aria-label="単語と文を検索" placeholder="英語でも日本語でも検索" autocomplete="off" autocapitalize="off" spellcheck="false" enterkeyhint="search">
      </div>
      <div class="fchips" role="group" aria-label="覚え具合でしぼり込む" id="list-status"></div>
      <div class="row between"><span class="note" id="list-count" role="status"></span><select id="list-cat" aria-label="種類"></select></div>
      <div id="list-rows"></div>
    </div>`;
    $("list-q").value = listQ;
    $("list-q").oninput = (e) => { listQ = e.target.value; listMax = LIST_PAGE; listOpen = null; renderListRows(); };
    $("list-cat").onchange = (e) => { listCat = e.target.value; listMax = LIST_PAGE; renderListRows(); };
  }
  $("list-mode").innerHTML = [["words", "単語"], ["sentences", "文"], ["log", "あゆみ"]].map(([k, l]) => `<button data-lm="${k}" aria-pressed="${k === listMode}">${l}</button>`).join("");
  const log = listMode === "log";
  $("list-log").hidden = !log;
  $("list-log").parentElement.classList.toggle("log", log);
  if (log) { renderLog(); return; }
  $("list-log").innerHTML = "";
  $("list-cat").innerHTML = LIST_CATS[listMode].map(([k, l]) => `<option value="${k}" ${k === listCat ? "selected" : ""}>${l}</option>`).join("");
  renderListRows();
}
function renderListRows() {
  const words = listMode === "words", kind = words ? "word" : "sentence", t = S.startOfDay(), lab = LIST_STATUS[listMode];
  const r = S.listItems(kind, words ? data.words : data.sentences, data.cards[kind], { q: listQ, status: listStatus, category: listCat });
  $("list-status").innerHTML = [["all", "すべて"], ...Object.entries(lab)].map(([k, l]) => `<button class="fchip" data-ls-status="${k}" aria-pressed="${k === listStatus}">${l} <small>${r.counts[k]}</small></button>`).join("");
  $("list-count").textContent = `${r.rows.length}件${listQ.trim() ? "・近い順" : "・復習が近い順"}`;
  const rows = r.rows.slice(0, listMax).map(({ item: x, card: c, status }) => {
    const open = listOpen === x.id, due = c ? (c.due <= t ? "今日" : fmtNext(Math.round((c.due - t) / S.DAY))) : "";
    const cls = status === "weak" ? "weak" : status === "learn" ? "learn" : status;
    const say = words ? x.word : x.text;
    return `<div class="li"><button class="iconbtn" data-say="${esc(say)}" aria-label="${words ? esc(x.word) + " の発音" : "読み上げ"}">${SPK}</button>
      <button class="grow li-open" data-ls-open="${esc(x.id)}" aria-expanded="${open}"><span class="${words ? "w" : "s"}">${esc(say)}</span><span class="m">${esc(words ? x.meaning : x.ja || "")}</span></button>
      <span class="li-st"><span class="st ${cls}">${lab[status]}</span>${due ? `<span class="m">${due}</span>` : ""}</span></div>
      ${open ? `<div class="li-more">${words
        ? `<div><span class="ipa" style="font-size:18px">${esc(x.ipa)}</span></div><div class="ex">${exHTML(x)}</div><div class="tr">${esc(x.translation)}</div>${(x.synonyms || []).length ? `<div class="note">類義語：${x.synonyms.map(esc).join("、")}</div>` : ""}<div><button class="btn sm" data-say="${esc(x.example)}">${SPK}例文</button></div>`
        : `<div class="note">${esc(x.scene || "")}${c && c.best != null ? ` · 最高 ${c.best}点` : ""}</div><div><button class="btn sm" data-say="${esc(x.text)}" data-rate="0.7">${SLOW}ゆっくり</button></div>`}</div>` : ""}`;
  }).join("");
  const rest = r.rows.length - listMax;
  $("list-rows").innerHTML = rows
    ? `<div class="list">${rows}</div>${rest > 0 ? `<button class="btn" id="list-next" style="width:100%;justify-content:center;margin-top:12px">さらに表示（残り${rest}件）</button>` : ""}`
    : `<div class="list"><div class="li"><span class="note">${listQ.trim() || listStatus !== "all" || listCat !== "all" ? "見つかりませんでした。別の言葉で探すか、しぼり込みを「すべて」に戻してください。" : "まだありません"}</span></div></div>`;
  if ($("list-next")) $("list-next").onclick = () => { listMax += LIST_PAGE; renderListRows(); };
}
/* ---------- Azure の費用（v0.29.0） ----------
   GitHub Actions「Cost report」が1日1回 Cost Management から読んだ値（Table の cost/latest）を出すだけ。アプリは課金 API を呼ばない */
let costInfo; // undefined＝未読み込み、null＝まだ取得していない
let costBusy = false;
async function loadCost() {
  if (costBusy) return;
  costBusy = true;
  try { costInfo = await api("cost"); } catch (e) { costInfo = { loadError: true }; }
  costBusy = false;
  if (!$("view-settings").hidden) renderSettings();
}
function money(x, cur) {
  try { return new Intl.NumberFormat("ja-JP", { style: "currency", currency: cur || "JPY", maximumFractionDigits: cur === "JPY" || !cur ? 0 : 2 }).format(x || 0); }
  catch (e) { return `${(x || 0).toLocaleString()} ${cur || ""}`; }
}
function costHTML() {
  const c = costInfo;
  if (c === undefined) return `<p class="note" style="margin:0">読み込んでいます…</p>`;
  if (c && c.loadError) return `<p class="note" style="margin:0">費用を読み込めませんでした。<button class="linkbtn" id="cost-reload">もう一度</button></p>`;
  if (!c || !c.month) return `<p class="note" style="margin:0">まだ取得していません。GitHub Actions の「Cost report」を設定すると、1日1回ここに表示します（手順は docs/COST.md）。${c && c.error ? `<br>前回の失敗：${esc(c.error)}` : ""}</p>`;
  const cur = c.currency;
  const rows = (c.month.services || []).filter((x) => x.cost > 0).map((x) => `<li>${esc(x.name)}：${money(x.cost, cur)}</li>`).join("");
  const d = new Date(c.at);
  return `<p style="margin:0"><b style="font-size:20px">${money(c.month.total, cur)}</b> <span class="note">今月（1日から）</span></p>
      ${rows ? `<ul class="rv" style="margin:0">${rows}</ul>` : `<p class="note" style="margin:0">今月はまだ費用が出ていません（無料枠の範囲など）。</p>`}
      <p class="note" style="margin:0">先月：${money(c.last && c.last.total, cur)}</p>
      <p class="note" style="margin:0">取得：${esc(S.ymd(d.getTime()))} ${esc(d.toTimeString().slice(0, 5))}（1日1回）${c.error ? `<br>⚠ 最後の取得に失敗しました：${esc(c.error)}` : ""}</p>
      <p class="note" style="margin:0">Azure Cost Management の推定額です。税・クレジットは含まず、反映まで数時間〜最大72時間（従量課金）かかることがあります。正式な金額は請求書で確認してください。</p>
      <button class="linkbtn" id="cost-reload" style="align-self:flex-start">表示を更新</button>`;
}

/* ---------- 設定タブ（v0.28.0。それまでは一覧タブの下にあった） ---------- */
function renderSettings() {
  const v = $("view-settings");
  if (costInfo === undefined) loadCost();
  v.innerHTML = `<div style="display:flex;flex-direction:column;gap:12px">
    <div class="card settings">
      <h2 class="set-h">📚 学習の量</h2>
      <p class="note" style="margin:-8px 0 0">1日に出す新しい単語・文の数と、復習の上限（超えた分は翌日以降に回す）</p>
      <label for="npd">1日の新しい単語 <select id="npd">${[5, 10, 15, 20].map((n) => `<option ${n === st().newPerDay ? "selected" : ""}>${n}</option>`).join("")}</select> 語</label>
      <label for="nsd">1日の新しい文 <select id="nsd">${[3, 5, 8, 10].map((n) => `<option ${n === st().newSentencesPerDay ? "selected" : ""}>${n}</option>`).join("")}</select> 文</label>
      <label for="rcw">1日の単語の復習 <select id="rcw">${[20, 30, 40, 60].map((n) => `<option ${n === (st().reviewCapWord ?? S.REVIEW_CAP.word) ? "selected" : ""}>${n}</option>`).join("")}</select> 語まで</label>
      <label for="rcs">1日の文の復習 <select id="rcs">${[5, 10, 15, 20].map((n) => `<option ${n === (st().reviewCapSent ?? S.REVIEW_CAP.sentence) ? "selected" : ""}>${n}</option>`).join("")}</select> 文まで</label>
    </div>
    <div class="card settings">
      <h2 class="set-h">💴 Azure の費用</h2>
      ${costHTML()}
    </div>
    <div class="card settings">
      <h2 class="set-h">🗣️ シャドーイング</h2>
      <label for="strict">採点の厳しさ <select id="strict">${Object.entries(S.STRICTNESS).map(([k, v]) => `<option value="${k}" ${k === st().strictness ? "selected" : ""}>${esc(v.label)}</option>`).join("")}</select></label>
      <label><input type="checkbox" id="hide" ${st().hideText ? "checked" : ""}> 評価前は文をぼかす（聞き取り重視）</label>
      <label><input type="checkbox" id="prosody" ${st().prosody === true ? "checked" : ""}> リズム・抑揚も評価する（Azure の追加料金）</label>
      <p class="note" style="margin:-6px 0 0 28px">強勢・イントネーション・話す速さ・リズムの点と、余計な区切り・単調な言い方を表示します。発音評価の料金に、評価した音声の長さの分だけ追加料金がかかります（無料枠 F0 で使えるかは未確認）。判定点と復習の評価には入れません。</p>
    </div>
    <div class="card settings">
      <h2 class="set-h">🔊 音声</h2>
      ${outputSelectHTML("out-sel-settings")}
      ${gainSelectHTML("gain-sel-settings")}
      <p class="note" style="margin:0">今月の読み上げ（Azure）：約${(st().tts && st().tts.month === S.ymd().slice(0, 7) ? st().tts.chars : 0).toLocaleString()}文字 ／ 無料枠 500,000文字。一度聞いた音声は端末に保存され、再生しても文字数は増えません。</p>
      <details id="diag"><summary>音声の診断情報（アプリ v${APP_VERSION}）</summary>
        <pre class="note" id="diag-body" style="white-space:pre-wrap;word-break:break-all;margin:8px 0">${esc(diagText())}</pre>
        <button class="btn" id="diag-refresh">更新</button>
      </details>
    </div>
    <div class="card settings">
      <h2 class="set-h">💬 フィードバック</h2>
      ${hubOn() ? `<div class="sharebox">
        <label><input type="checkbox" id="share-toggle" ${st().shareFeedback === true ? "checked" : ""}> 👎 やご意見を作者にも送る（匿名）</label>
        <p class="note" style="margin:0">送る・送らないは、送るたびに選べます。<button class="linkbtn" id="share-detail">送る内容を見る</button>　端末 ID：<code>${esc((st().instanceId || "").slice(0, 8))}…</code> <button class="linkbtn" id="share-reset">作り直す</button></p>
      </div>` : ""}
      <details id="fb-details"><summary>送ったフィードバック</summary>
        <div class="list fbhist" id="fb-hist" style="margin-top:8px">${fbHistoryHTML()}</div>
      </details>
    </div>
    <div class="card settings">
      <h2 class="set-h">📦 教材とデータ</h2>
      ${contentHTML()}
      <details ${data.words.length ? "" : "open"}><summary>データ管理</summary>
        <p class="note">最初に入っている単語とシャドーイング用の文を取り込みます。同じIDのデータは上書きされます（復習の記録は消えません）。</p>
        <button class="btn" id="import">初期データを取り込む</button>
      </details>
    </div>
    <div class="card settings">
      <h2 class="set-h">🔄 アプリの更新</h2>
      ${templateHTML()}
    </div>
  </div>`;
  $("npd").onchange = (e) => { st().newPerDay = +e.target.value; saveSettings(); buildWordQueue(); renderStudy(); };
  $("nsd").onchange = (e) => { st().newSentencesPerDay = +e.target.value; saveSettings(); buildSentenceQueue(); renderShadow(); };
  $("rcw").onchange = (e) => { st().reviewCapWord = +e.target.value; saveSettings(); buildWordQueue(); renderStudy(); };
  $("rcs").onchange = (e) => { st().reviewCapSent = +e.target.value; saveSettings(); buildSentenceQueue(); renderShadow(); };
  $("strict").onchange = (e) => { st().strictness = e.target.value; saveSettings(); renderShadow(); };
  $("prosody").onchange = (e) => { st().prosody = e.target.checked; saveSettings(); };
  if ($("cost-reload")) $("cost-reload").onclick = () => { costInfo = undefined; renderSettings(); };
  if ($("share-toggle")) {
    $("share-toggle").onchange = (e) => { st().shareFeedback = e.target.checked; st().shareAskedAt = new Date().toISOString(); saveSettings(); };
    $("share-detail").onclick = () => openShareConsent(false);
    $("share-reset").onclick = () => {
      if (!confirm("端末 ID を作り直しますか？ これまでに作者へ送ったフィードバックと、今後のフィードバックは結び付かなくなります。")) return;
      st().instanceId = crypto.randomUUID ? crypto.randomUUID() : String(Math.random()).slice(2) + Date.now();
      saveSettings(); renderSettings();
    };
  }
  $("hide").onchange = (e) => { st().hideText = e.target.checked; saveSettings(); renderShadow(); };
  bindOutputSelect("out-sel-settings", () => { renderSettings(); renderShadow(); });
  bindGainSelect("gain-sel-settings", () => { renderSettings(); renderShadow(); });
  $("diag-refresh").onclick = async () => { await refreshOutputs(); $("diag-body").textContent = diagText(); };
  $("import").onclick = importSeed;
  if ($("content-pull")) {
    $("content-pull").onclick = () => pullContent(false);
    $("content-auto").onchange = (e) => { st().contentAuto = e.target.checked; saveSettings(); };
  }
  $("tpl-on").onchange = (e) => { st().templateCheck = e.target.checked; saveSettings(); if (e.target.checked) checkTemplate(true); else renderSettings(); };
  if ($("tpl-check")) $("tpl-check").onclick = () => checkTemplate(true);
  $("fb-details").ontoggle = (e) => { if (e.target.open && !fbHistory) loadFbHistory(); };
}
// 一覧・設定のうち、表示中のものだけ描き直す
function rerenderPanels() {
  if (!$("view-list").hidden) renderList();
  if (!$("view-settings").hidden) renderSettings();
}
/* ---------- テンプレートの更新のお知らせ（v0.25.0） ----------
   テンプレートから作ったリポジトリには「Sync fork」がなく、更新に気づきにくい。
   公開テンプレートの CHANGELOG.md を1日1回読み、自分の版より新しい版があれば知らせる（読みに行くだけで、こちらからは何も送らない）。
   設定タブで止められる（settings.templateCheck = false）。結果は端末に保存（localStorage） */
const TPL_REPO = "https://github.com/yo-yon/english-trainer-template";
const TPL_CHANGELOG_RAW = "https://raw.githubusercontent.com/yo-yon/english-trainer-template/main/CHANGELOG.md";
const TPL_KEY = "et-template";
let tplInfo = null, tplBusy = false, tplError = "";
const tplLoad = () => { try { return JSON.parse(localStorage.getItem(TPL_KEY) || "null"); } catch (e) { return null; } };
const tplSave = (x) => { try { localStorage.setItem(TPL_KEY, JSON.stringify(x)); } catch (e) {} };
const tplNewer = () => (tplInfo ? S.newerVersions(tplInfo.list, APP_VERSION) : []);
async function checkTemplate(force) {
  if (st().templateCheck === false || tplBusy) return;
  const cached = tplLoad();
  tplInfo = cached;
  if (force || !cached || !(Date.now() - (cached.at || 0) < S.DAY)) {
    tplBusy = true; tplError = "";
    if (force && !$("view-settings").hidden) renderSettings();
    try {
      const r = await fetch(TPL_CHANGELOG_RAW, { cache: "no-store", credentials: "omit", referrerPolicy: "no-referrer" });
      if (!r.ok) throw new Error(String(r.status));
      tplInfo = { at: Date.now(), list: S.parseChangelog(await r.text()).slice(0, 30), seen: (cached && cached.seen) || "" };
      tplSave(tplInfo);
    } catch (e) { tplError = "テンプレートの更新を確認できませんでした（通信を確認して、あとでもう一度）。"; }
    finally { tplBusy = false; }
  }
  const nw = tplNewer();
  // 新しい版を見つけたら一度だけお知らせ（同じ版では二度出さない）
  if (nw.length && tplInfo.seen !== nw[0].v) {
    showBanner(`テンプレートに新しい版 v${nw[0].v} があります（いまは v${APP_VERSION}）。取り込み方は「設定」の「テンプレートの更新」にあります。`);
    tplInfo.seen = nw[0].v; tplSave(tplInfo);
  }
  rerenderPanels();
}
function templateHTML() {
  const on = st().templateCheck !== false;
  const nw = on ? tplNewer() : [];
  const status = !on ? "確認していません"
    : tplBusy ? "確認しています…"
    : tplError ? esc(tplError)
    : !tplInfo ? "まだ確認していません"
    : nw.length ? `<b>新しい版が${nw.length}つあります</b>（いまは v${APP_VERSION}）`
    : `最新です（v${APP_VERSION}）。最後の確認：${esc(S.ymd(tplInfo.at))}`;
  const items = nw.slice(0, 5).map((x) => `<li><b>v${esc(x.v)}</b>${x.date ? `（${esc(x.date)}）` : ""}${x.note ? `<br><span class="note">${esc(x.note)}</span>` : ""}</li>`).join("");
  return `<div class="sharebox">
      <p style="margin:0"><b>テンプレートの更新</b> <span class="note">テンプレートから作った人向け。新しい版が出たら知らせます</span></p>
      <label><input type="checkbox" id="tpl-on" ${on ? "checked" : ""}> 1日1回、テンプレートの更新を確認する</label>
      <p class="note" style="margin:0">${status}</p>
      ${items ? `<ul class="rv" style="margin:0">${items}</ul>${nw.length > 5 ? `<p class="note" style="margin:0">ほか${nw.length - 5}つ</p>` : ""}` : ""}
      ${nw.length ? `<p class="note" style="margin:0">自分の版より新しい版の「変わったファイル」を、古い順にすべて取り込んでください。</p>
      <div class="row"><a class="btn" href="${TPL_REPO}/blob/main/CHANGELOG.md" target="_blank" rel="noopener">変更履歴を見る</a><a class="btn" href="${TPL_REPO}/blob/main/docs/UPDATING.md" target="_blank" rel="noopener">取り込み方</a></div>` : ""}
      ${on ? `<button class="btn" id="tpl-check"${tplBusy ? " disabled" : ""}>今すぐ確認する</button>` : ""}
    </div>`;
}

/* ---------- 共通の教材（v0.19.0） ----------
   作者が毎週公開する一般的な教材（単語・文・会話の場面）を、自分の Table に取り込む。週1回は自動、ボタンでいつでも */
function contentHTML() {
  const c = data.content;
  if (!c || !c.enabled) return "";
  const last = c.last ? `前回届いた分：${esc(c.last.packs.join("・"))}（単語${c.last.words}語・文${c.last.sentences}文・場面${c.last.scenes}）` : "まだ届いていません";
  return `<div class="sharebox">
      <p style="margin:0"><b>共通の教材</b> <span class="note">毎週、単語・文・会話の場面が届きます（字幕ログを使わない一般的な教材）</span></p>
      <label><input type="checkbox" id="content-auto" ${st().contentAuto !== false ? "checked" : ""}> 週に1回、自動で取り込む</label>
      <p class="note" style="margin:0">${last}${c.lastCheck ? `。最後の確認：${esc(S.ymd(Date.parse(c.lastCheck)))}` : ""}</p>
      <button class="btn" id="content-pull">新しい教材を取り込む</button>
    </div>`;
}
let contentBusy = false;
async function pullContent(auto) {
  if (contentBusy || !data.content || !data.content.enabled) return;
  if (auto && st().contentAuto === false) return;
  contentBusy = true;
  const b = $("content-pull"); if (b) { b.disabled = true; b.textContent = "確認しています…"; }
  try {
    const r = await api("content-pull", { method: "POST", body: JSON.stringify({ auto: !!auto }) });
    if (r && r.skipped) return;
    const a = (r && r.added) || { words: 0, sentences: 0, scenes: 0 };
    const n = a.words + a.sentences + a.scenes;
    if (n) {
      showBanner(`共通の教材が届きました：単語${a.words}語・文${a.sentences}文・会話の場面${a.scenes}つ${r.more ? "（続きは次の確認で届きます）" : ""}`);
      scenes = null; await load();
    } else if (!auto) {
      showBanner(r && r.errors && r.errors.length ? "教材を取り込めませんでした。時間をおいてもう一度試してください。" : "新しい教材はありません。");
      if (data.content) data.content.lastCheck = r && r.lastCheck;
    }
  } catch (e) {
    if (!auto) showBanner(e.status === 409 ? "共通の教材はオフになっています（CONTENT_FEED_URL）。" : "教材の置き場に接続できませんでした。時間をおいてもう一度試してください。");
  } finally {
    contentBusy = false;
    rerenderPanels();
  }
}
async function importSeed() {
  if (data.words.length && !confirm("すでにデータがあります。初期データで上書きしますか？（同じIDの単語・文・復習状態が上書きされます）")) return;
  const b = $("import"); b.disabled = true; b.textContent = "取り込み中…";
  try {
    const get = (n) => fetch(`/seed/${n}.json`, { cache: "no-store" }).then((r) => (r.ok ? r.json() : null));
    const [words, sentences] = await Promise.all([get("words"), get("sentences")]);
    if (!words || !sentences) throw new Error("seed");
    // 別の単語帳から学習記録を移す場合だけ、seed/progress.json を置く（{ wordCards, settings }）。無ければ単語と文だけ
    const prog = await get("progress").catch(() => null);
    const body = { words, sentences, ...(prog ? { wordCards: prog.wordCards, settings: prog.settings } : {}) };
    const r = await api("import", { method: "POST", body: JSON.stringify(body) });
    showBanner(`取り込みました：単語${r.words}語、文${r.sentences}文` + (r.wordCards ? `、復習状態${r.wordCards}件` : ""));
    await load();
  } catch (e) {
    showBanner("取り込みに失敗しました。");
  } finally { b.disabled = false; b.textContent = "初期データを取り込む"; }
}

/* ================= フィードバック（👎・ご意見・要望） ================= */
const FB_CATS = {
  word: ["意味・訳が違う", "発音記号・強勢が違う", "類義語がおかしい", "例文が不自然", "音声がおかしい", "その他"],
  sentence: ["英文がおかしい", "訳が違う", "評価が厳しすぎる", "評価が甘すぎる", "音声がおかしい", "その他"],
  quiz: ["正解なのに不正解", "不正解なのに正解", "選択肢・問題がおかしい", "その他"],
  app: ["あったらいい機能", "使いにくい", "不具合", "その他"],
};
let fbCtx = null, fbCat = "";
function deviceKind() { return /Mobi|Android|iPhone/i.test(navigator.userAgent) ? "mobile" : "desktop"; }
function currentTab() { return TABS.find((t) => !$("view-" + t).hidden) || ""; }
function openFeedbackFor(type) {
  if (type === "word" && wCur) {
    openFeedback({ kind: "content", targetType: "word", targetId: wCur.id, targetText: wCur.word, title: "この単語の内容を報告" });
  } else if (type === "sentence" && sCur) {
    const detail = sResult ? { pron: sResult.pron, judge: sResult.judge, strictness: st().strictness, acc: sResult.acc, flu: sResult.flu, comp: sResult.comp, recognized: sResult.recognized } : undefined;
    openFeedback({ kind: "content", targetType: "sentence", targetId: sCur.id, targetText: sCur.text, detail, title: "この文の内容・評価を報告" });
  } else if (type === "quiz" && quiz && quiz.qs[quiz.i]) {
    const q = quiz.qs[quiz.i];
    const detail = { mode: q.k, answer: quiz.answer ?? quiz.picked ?? null, judged: quiz.verdict ? !!quiz.verdict.ok : null, comment: quiz.verdict ? quiz.verdict.comment : "" };
    openFeedback({ kind: "content", targetType: "quiz", targetId: q.w.id, targetText: q.w.word, detail, title: "クイズの判定・問題を報告" });
  }
}
function openFeedback(ctx) {
  fbCtx = ctx; fbCat = "";
  const cats = ctx.kind === "app" ? FB_CATS.app : FB_CATS[ctx.targetType] || FB_CATS.app;
  $("fb-title").textContent = ctx.title;
  $("fb-target").textContent = ctx.targetText ? "対象：" + ctx.targetText : "あったらいい機能、使いにくいところ、不具合などを教えてください。";
  $("fb-cats").innerHTML = cats.map((c) => `<button type="button" role="radio" aria-checked="false" data-cat="${esc(c)}">${esc(c)}</button>`).join("");
  $("fb-label").textContent = ctx.kind === "app" ? "内容（必須）" : "コメント（任意）";
  $("fb-comment").value = ""; $("fb-err").hidden = true;
  // 作者にも送る（受付が設定されている環境だけ表示。初期値は本人の設定に従う）
  $("fb-share-row").hidden = !hubOn();
  $("fb-share").checked = hubOn() && st().shareFeedback === true;
  $("fb").showModal();
}
$("fb-cats").addEventListener("click", (e) => {
  const b = e.target.closest("[data-cat]"); if (!b) return;
  fbCat = b.dataset.cat;
  for (const x of $("fb-cats").children) x.setAttribute("aria-checked", x === b);
  $("fb-err").hidden = true;
});
$("fb-form").addEventListener("submit", async (e) => {
  if (e.submitter && e.submitter.value !== "send") return; // やめる → そのまま閉じる
  e.preventDefault();
  const comment = $("fb-comment").value.trim();
  const err = (t) => { $("fb-err").textContent = t; $("fb-err").hidden = false; };
  if (!fbCat) return err("種類を選んでください。");
  if (fbCtx.kind === "app" && !comment) return err("内容を書いてください。");
  const send = $("fb-send"); send.disabled = true;
  try {
    const { title, ...rest } = fbCtx;
    const shareIt = hubOn() && $("fb-share").checked;
    const r = await api("feedback", { method: "POST", body: JSON.stringify({ ...rest, category: fbCat, comment, share: shareIt, instanceId: st().instanceId, context: { tab: currentTab(), version: APP_VERSION, device: deviceKind() } }) });
    $("fb").close();
    st().fbCount = (st().fbCount || 0) + 1; saveSettings();
    const sh = r && r.share;
    showBanner(sh === "sent" ? "フィードバックを保存し、作者にも送りました。ご協力ありがとうございます！"
      : sh === "failed" ? "フィードバックを保存しました（作者への送信はできませんでした。時間をおいて送り直す必要はありません）。"
      : "フィードバックを保存しました。ありがとうございます。");
    maybeAskShareAgain();
    fbHistory = null;
    rerenderPanels();
  } catch (x) {
    err("送れませんでした。通信状況を確認して、もう一度送ってください。");
  } finally { send.disabled = false; }
});
$("open-idea").onclick = () => openFeedback({ kind: "app", title: "ご意見・要望" });

let fbHistory = null;
async function loadFbHistory() {
  try { fbHistory = await api("feedback"); } catch (e) { fbHistory = []; }
  const box = $("fb-hist"); if (box) box.innerHTML = fbHistoryHTML();
}
function fbHistoryHTML() {
  if (!fbHistory) return '<div class="li"><span class="note">読み込み中…</span></div>';
  if (!fbHistory.length) return '<div class="li"><span class="note">まだありません</span></div>';
  return fbHistory.slice(0, 30).map((f) => `<div class="li"><div class="grow">
      <div class="m">${esc((f.at || "").slice(0, 10))} · ${f.kind === "app" ? "ご意見" : "👎 " + ({ word: "単語", sentence: "文", quiz: "クイズ" }[f.targetType] || esc(f.targetType))} · ${esc(f.category)}</div>
      ${f.targetText ? `<div class="s">${esc(f.targetText)}</div>` : ""}${f.comment ? `<div class="m">${esc(f.comment)}</div>` : ""}</div>
      ${f.share && f.share.status === "sent" ? `<div class="m">作者にも送信済み</div>` : ""}</div>
      <span class="st ${f.status === "open" ? "learn" : "done"}">${f.status === "open" ? "未対応" : "対応済み"}</span></div>`).join("");
}

/* ================= 作者へのフィードバック送信（同意） ================= */
// 初期設定は「送らない」。受付が設定されている環境で、初回に一度だけ協力をお願いする。
// 断った人には、フィードバックを3件以上書いて14日たったときに、もう一度だけお願いする。
const hubOn = () => !!(data.hub && data.hub.enabled);
const SHARE_PREVIEW = {
  sent: ["フィードバックの種類とコメント（メール・URL・電話番号などは自動で消します）", "対象の単語・文と、そのときの点数", "アプリのバージョン、PC かスマホか", "ランダムな端末 ID（いつでも作り直せます）"],
  notSent: ["名前、メールアドレス、サインインしたアカウント", "録音した音声", "あなたの Azure の情報（URL・キーなど）", "学習の記録（どの単語を覚えたか、など）"],
};
function openShareConsent(again) {
  $("share-title").textContent = again ? "改めてのお願い：作者にフィードバックを届けませんか？" : "作者にフィードバックを届けませんか？";
  $("share-sent").innerHTML = SHARE_PREVIEW.sent.map((t) => `<li>${esc(t)}</li>`).join("");
  $("share-not").innerHTML = SHARE_PREVIEW.notSent.map((t) => `<li>${esc(t)}</li>`).join("");
  $("share-id").textContent = st().instanceId || "";
  $("share").showModal();
}
$("share-form").addEventListener("submit", (e) => {
  const v = e.submitter && e.submitter.value;
  if (v === "yes") { st().shareFeedback = true; showBanner("ありがとうございます！ 👎 やご意見を、作者にも届けます（設定は「設定」でいつでも変えられます）。"); }
  else if (v === "no") { st().shareFeedback = false; }
  st().shareAskedAt = new Date().toISOString();
  saveSettings();
  if ($("view-list")) rerenderPanels();
});
function maybeAskShare() {
  if (!hubOn() || st().shareFeedback !== undefined) return;
  setTimeout(() => { if (!$("fb").open) openShareConsent(false); }, 1200);
}
function maybeAskShareAgain() {
  if (!hubOn() || st().shareFeedback !== false || st().shareAskedAgain) return;
  const asked = Date.parse(st().shareAskedAt || 0);
  if ((st().fbCount || 0) >= 3 && Date.now() - asked > 14 * 86400000) {
    st().shareAskedAgain = true; saveSettings();
    setTimeout(() => openShareConsent(true), 800);
  }
}

/* ---------- タブとクリック ---------- */
let curTab = "today", focusBack = "today";
const FOCUS_TABS = ["study", "shadow"];
const TABS = ["today", "study", "shadow", "talk", "quiz", "list", "settings"];
function tab(which) {
  // 単語・シャドーイングは、×で「始めた画面」（今日か練習）に戻る
  if (FOCUS_TABS.includes(which) && !FOCUS_TABS.includes(curTab)) focusBack = curTab === "today" ? "today" : "quiz";
  curTab = which;
  for (const t of TABS) $("view-" + t).hidden = which !== t;
  if (which === "today") { if (/^今日の分を終えました/.test($("banner").textContent)) showBanner(""); renderToday(); }
  if (which === "list") renderList();
  if (which === "settings") renderSettings();
  if (which === "quiz" && sounds) renderSounds();
  else if (which === "quiz" && dict) renderDict();
  else if (which === "quiz" && comp) renderCompose();
  else if (which === "quiz" && !quiz) renderQuizMenu();
  if (which === "shadow") renderShadow();
  if (which === "talk") renderTalk();
  updateChrome();
}
/* ---------- 下のタブ4つと、練習中の全画面（v0.40.0） ----------
   画面（view）は今までの7つのまま。下のタブは 今日／練習／会話／記録、設定は右上の歯車。
   単語・シャドーイングと、クイズ・瞬間作文・ディクテーション・苦手な音・会話・持ちネタの最中は、見出しとタブを隠す */
document.querySelectorAll("[data-nav]").forEach((b) => (b.onclick = () => { showBanner(""); tab(b.dataset.nav); window.scrollTo(0, 0); }) /* 前の画面のお知らせは残さない */);
/** いま全画面にするか。するなら { title, done, total }（total がなければ進み具合を出さない） */
function focusInfo() {
  if (!loaded) return null;
  if (curTab === "study") { const r = todayRings().w; return { title: "単語", done: r.done, total: r.total, unit: "語" }; }
  if (curTab === "shadow") { const r = todayRings().s; return { title: "シャドーイング", done: r.done, total: r.total, unit: "文" }; }
  if (curTab === "quiz") {
    if (sounds) return { title: "苦手な音" };
    const run = (x, title) => { const left = (x.cur ? 1 : 0) + x.queue.length; return { title, done: x.done || 0, total: (x.done || 0) + left, unit: "問" }; };
    if (dict) return run(dict, "ディクテーション");
    if (comp) return run(comp, comp.mode === "weekly" ? "今週のまとめ" : "瞬間作文");
    if (quiz) return { title: "単語クイズ", done: Math.min(quiz.i, quiz.qs.length), total: quiz.qs.length, unit: "問" };
  }
  if (curTab === "talk") {
    if (talk) return talk.review ? { title: "振り返り" } : { title: "会話", done: myTalkTurns(), total: TALK_MAX, unit: "回" };
    if (story) return { title: "持ちネタ" };
  }
  return null;
}
function updateChrome() {
  if (!$("focusbar")) return;
  const f = focusInfo(), d = new Date();
  document.body.classList.toggle("focus", !!f);
  $("top").hidden = !!f; $("bottomnav").hidden = !!f; $("focusbar").hidden = !f;
  $("top-links").hidden = curTab !== "settings";
  document.querySelectorAll("[data-nav]").forEach((b) => { if (b.dataset.nav === curTab) b.setAttribute("aria-current", "page"); else b.removeAttribute("aria-current"); });
  $("page-title").textContent = { today: `${d.getMonth() + 1}月${d.getDate()}日（${"日月火水木金土"[d.getDay()]}）`, talk: "会話", list: "記録", settings: "設定" }[curTab] || "練習";
  if (!f) return;
  const has = f.total > 0, left = has ? Math.max(0, f.total - f.done) : 0;
  $("focus-title").textContent = f.title;
  $("focus-track").hidden = !has;
  $("focus-fill").style.width = has ? Math.min(100, (f.done / f.total) * 100) + "%" : "0";
  $("focus-rest").textContent = has ? (left ? `あと${left}${f.unit}` : "終わり") : "";
}
function closeFocus() {
  if (micBusy()) { showBanner("録音中です。「■ 話し終わった」を押してから戻ってください。"); return; }
  stopAudio();
  if (curTab === "study" || curTab === "shadow") { tab(focusBack); window.scrollTo(0, 0); return; }
  if (curTab === "quiz") {
    if (quiz && !sounds && !dict && !comp && quiz.i > 0 && quiz.i < quiz.qs.length && !$("menu-quiz") && !confirm("クイズをやめますか？（ここまでの結果は表示されません）")) return;
    sounds = null; dict = null; comp = null; renderQuizMenu();
  } else if (curTab === "talk") {
    if (talk && !talk.review) { $("talk-quit").click(); return; } // 途中なら確認してからやめる
    if (talk) { talk = null; renderTalk(); } else if ($("story-back")) $("story-back").click();
  }
  window.scrollTo(0, 0);
}
$("focus-close").onclick = closeFocus;
// 会話・練習は画面ごとの処理の中で描き直すので、中身が変わったら見出しも合わせる
{ const mo = new MutationObserver(() => updateChrome()); TABS.forEach((t) => mo.observe($("view-" + t), { childList: true })); }

document.addEventListener("click", (e) => {
  unlockAudio();
  const s = e.target.closest("[data-say]"); if (s) { say(s.dataset.say, s.dataset.rate ? +s.dataset.rate : 0.9, phStageFor(s)); return; }
  const mp = e.target.closest("[data-mo-play]"); if (mp) { stopAudio(); playMotion(mp.closest("[data-mo-ph]")); return; }
  const ms = e.target.closest("[data-mo-step]"); if (ms) {
    stopAudio(); stopMotion();
    const el = ms.closest("[data-mo-ph]"), i = +ms.dataset.moStep, x = M.phonemeMotion(el.dataset.moPh).steps[i];
    drawPh(el, x.p, x, i); return;
  }
  // ＋保存のボタンは data-scene（保存先の場面名）も持つので、場面のボタンより先に調べる（v0.33.0 で修正。以前は会話の道具を保存できなかった）
  const sp = e.target.closest("[data-phrase]"); if (sp) { savePhrase(sp); return; }
  const scb = e.target.closest("[data-scene]"); if (scb) { startTalk(scb.dataset.scene); return; }
  const stb = e.target.closest("[data-story]"); if (stb) { openStory(stb.dataset.story); return; }
  const dp = e.target.closest("[data-del-phrase]"); if (dp) { deletePhrase(dp.dataset.delPhrase); return; }
  const ep = e.target.closest("[data-edit-phrase]"); if (ep) { openPhraseEdit(ep.dataset.editPhrase); return; }
  const g = e.target.closest("[data-grade]"); if (g) { gradeWord(g.dataset.grade); return; }
  const dr = e.target.closest("[data-drill]"); if (dr) { startDrill(dr.dataset.drill); return; }
  const pw = e.target.closest("[data-pw]"); if (pw) { openWord = +pw.dataset.pw; drill = null; renderShadow(); return; }
  const lm = e.target.closest("[data-lm]"); if (lm) { listMode = lm.dataset.lm; listCat = "all"; listStatus = "all"; listMax = LIST_PAGE; listOpen = null; renderList(); return; }
  const lf = e.target.closest("[data-ls-status]"); if (lf) { listStatus = lf.dataset.lsStatus; listMax = LIST_PAGE; listOpen = null; renderListRows(); return; }
  const mt = e.target.closest("[data-mouth-toggle]"); if (mt) { stopAudio(); st().mouth = !st().mouth; saveSettings(); if (sounds && curTab === "quiz") renderSounds(); else renderShadow(); return; }
  const tp = e.target.closest("[data-talk-panel]"); if (tp) { talkPanel = talkPanel === tp.dataset.talkPanel ? "" : tp.dataset.talkPanel; stOpen = pbOpen = true; renderTalk(); return; }
  const sg = e.target.closest("[data-scene-group]"); if (sg) { sceneGroup = sg.dataset.sceneGroup; sceneMax = SCENE_PAGE; renderSceneRows(); return; }
  const lo = e.target.closest("[data-ls-open]"); if (lo) { listOpen = listOpen === lo.dataset.lsOpen ? null : lo.dataset.lsOpen; renderListRows(); return; }
  const tg = e.target.closest("[data-today-go]"); if (tg) { tab(tg.dataset.todayGo); window.scrollTo(0, 0); return; }
  if (e.target.closest("[data-five]")) { toggleFive(); return; }
  const lsb = e.target.closest("[data-ls]"); if (lsb) { listenClick(lsb); return; }
  const cn = e.target.closest("[data-cal]"); if (cn) { calOffset = Math.max(-1, Math.min(0, calOffset + +cn.dataset.cal)); renderLog(); return; }
  const fb = e.target.closest("[data-fb]"); if (fb) { openFeedbackFor(fb.dataset.fb); return; }
  const m = e.target.closest("[data-mode]"); if (m) { startQuiz(m.dataset.mode); return; }
  const pr = e.target.closest("[data-practice]"); if (pr) { if (pr.dataset.practice === "compose") startCompose(); if (pr.dataset.practice === "dict") startDict(); if (pr.dataset.practice === "sounds") startSounds(); if (pr.dataset.practice === "weekly") startCompose(weeklyItems(), "weekly"); return; }
  if (!quiz) return;
  if (quiz.state === "self") { const sf = e.target.closest("[data-self]"); if (sf) finishAnswer(sf.dataset.self === "1", ""); return; }
  if (quiz.state !== "ask") return;
  const q = quiz.qs[quiz.i];
  const p = e.target.closest("[data-pick]");
  if (p && q.k === "synonym") { quiz.picked = p.dataset.pick; const ok = quiz.picked === quiz.opts.right; finishAnswer(ok, ok ? "" : `正解は ${quiz.opts.right}`); return; }
  const sy = e.target.closest("[data-syl]");
  if (sy && q.k === "stress") {
    quiz.picked = +sy.dataset.syl; const ok = quiz.picked === stressIdx(q.w);
    say(q.w.word, 0.75);
    finishAnswer(ok, ok ? "" : `強く読むのは ${sylls(q.w)[stressIdx(q.w)].toLowerCase()} です。${q.w.stressNote || ""}`);
  }
});

/* ================= 今日（続ける仕組み、v0.24.0） =================
   今日のリング（単語・シャドーイング・会話）、連続日数とお休み券、5分だけモード。
   記録は settings.habit：{ days: { "YYYY-MM-DD": { w 単語の回答数, n うち新しい単語, s 文, t 会話, f 5分だけモード, c 1日分として数えた } }, anchor, best }
   AI・Speech は使わない（費用なし） */
const habit = () => { const h = (st().habit = st().habit || {}); h.days = h.days || {}; return h; };
function habitDay() { const h = habit(), t = S.ymd(); return (h.days[t] = h.days[t] || {}); }
function todayRings() {
  const d = habit().days[S.ymd()] || {};
  return S.habitRings(d, { w: [wCur, ...wQueue].filter(Boolean).length, s: [sCur, ...sQueue].filter(Boolean).length }, TALK_GOAL);
}
/** 学習したら呼ぶ。今日の分を終えたら、その日を1日分として数える（一度数えた日は取り消さない） */
function habitTick(kind, extra) {
  if (!loaded) return;
  const h = habit(), d = habitDay();
  if (kind) { d[kind] = (d[kind] || 0) + 1; h.totals = h.totals || {}; h.totals[kind] = (h.totals[kind] || 0) + 1; }
  if (extra) d[extra] = (d[extra] || 0) + 1;
  checkCleared();
}
function checkCleared() {
  const h = habit(), d = habitDay(), r = todayRings();
  // その日の進み具合（%）。記録のカレンダーの濃さに使う。5分だけモードの日は、取り組んだリングでいちばん進んだもの
  d.p = Math.round((d.f ? S.habitFiveP(d, r) : (r.w.p + r.s.p + r.t.p) / 3) * 100);
  if (!d.c && S.habitCounts(d, r)) {
    d.c = 1;
    const sc = S.habitScan(h, S.ymd());
    h.best = sc.best;
    if ($("view-today").hidden) showBanner(`今日の分を終えました。${sc.current}日連続です（「今日」で確認できます）。`);
  }
  checkBadges(true);
  saveSettings();
  if (!$("view-today").hidden) renderToday();
}
/* ---------- 実績バッジ（v0.26.0） ----------
   条件は src/srs.js の BADGES。獲得した日は settings.habit.badges に残す（条件が後で下がっても消さない） */
function badgeCtx() {
  const h = habit(), t = h.totals || {};
  const sc = S.habitScan(h, S.ymd());
  const retBest = Math.max(0, ...Object.values(st().retention || {}).map((b) => {
    let n = 0, ok = 0; for (const x of Object.values(b)) { n += x.n || 0; ok += x.ok || 0; }
    return n >= 10 ? Math.round((ok / n) * 100) : 0;
  }));
  return {
    best: sc.best, cleared: sc.best > 0 ? 1 : 0,
    mature: Object.values(data.cards.word || {}).filter((c) => (c.interval || 0) >= 7).length,
    talks: t.t || 0, tools: t.tools || 0, clarify: t.clarify || 0,
    phrases: (data.phrases || []).length, retBest, weekly: Object.keys(st().weekly || {}).length,
  };
}
let badgeNew = new Set(); // この画面で新しく獲得したもの（「新しい」の印）
function checkBadges(notify) {
  if (!loaded) return [];
  const h = habit(), got = (h.badges = h.badges || {}), today = S.ymd();
  const fresh = S.badgeStatus(badgeCtx()).filter((b) => b.done && !got[b.id]);
  for (const b of fresh) { got[b.id] = today; badgeNew.add(b.id); }
  if (fresh.length) {
    saveSettings();
    if (notify) showBanner(fresh.length === 1 ? `バッジ「${fresh[0].name}」を獲得しました（「記録」の「あゆみ」で確認できます）。` : `バッジを${fresh.length}つ獲得しました：${fresh.map((b) => b.name).join("・")}（「記録」の「あゆみ」で確認できます）。`);
  }
  return fresh;
}
/* 会話の振り返りで数える：使えた会話の道具の数と、聞き返しのきっかけに聞き返せたか（toolsReviewHTML と同じ判定） */
function talkStats() {
  const mine = talk.history.filter((t) => t.who === "me").map((t) => t.text);
  const ci = talk.history.findIndex((t) => t.who === "ai" && t.challenge);
  const next = ci >= 0 ? talk.history.slice(ci + 1).find((t) => t.who === "me") : null;
  return { tools: S.toolsUsed(mine).length, clarify: !!(next && S.isClarify(next.text)) };
}
let calOffset = 0; // 記録のカレンダー：0＝今月、-1＝先月（日ごとの記録は62日分）
function calendarHTML(h, today, sc) {
  const base = new Date(today.slice(0, 7) + "-01T00:00:00Z");
  base.setUTCMonth(base.getUTCMonth() + calOffset);
  const ym = base.toISOString().slice(0, 7);
  const cells = S.habitMonth(h, ym, today, sc);
  const inMonth = cells.filter((c) => c.inMonth && c.date <= today);
  const doneN = inMonth.filter((c) => c.level === "done").length, restN = inMonth.filter((c) => c.level === "rest").length;
  const TXT = { done: "1日分", part: "半分以上", low: "少し", rest: "お休み券", miss: "なし", today: "今日", future: "", none: "記録前" };
  return `<article class="card cal">
    <div class="row between">
      <div class="row" style="gap:4px">
        <button class="iconbtn" data-cal="-1" aria-label="先月"${calOffset <= -1 ? " disabled" : ""}>‹</button>
        <b>${+ym.slice(0, 4)}年${+ym.slice(5)}月</b>
        <button class="iconbtn" data-cal="1" aria-label="次の月"${calOffset >= 0 ? " disabled" : ""}>›</button>
      </div>
      <span class="note">${doneN}日${restN ? `・お休み券${restN}回` : ""}</span>
    </div>
    <div class="calgrid">${"月火水木金土日".split("").map((x) => `<span class="note calh">${x}</span>`).join("")}${cells.map((c) => `<span class="calc ${c.level}${c.inMonth ? "" : " out"}${c.listen ? " lis" : ""}" title="${c.date} ${TXT[c.level]}${c.listen ? "・ながら聞き" : ""}">${c.day}<span class="sr">${TXT[c.level]}${c.listen ? "・ながら聞き" : ""}</span></span>`).join("")}</div>
    <div class="callegend note"><span><i class="calc low"></i>少し</span><span><i class="calc part"></i>半分以上</span><span><i class="calc done"></i>1日分</span><span><i class="calc rest"></i>お休み券</span><span><i class="calc lis"></i>ながら聞き</span></div>
  </article>`;
}
function retentionTrendHTML(today) {
  const ws = S.retentionWeeks(st().retention || {}, 4, today);
  const rows = ws.map((w) => `<div class="trend"><span class="note">${+w.week.slice(5, 7)}/${+w.week.slice(8)}〜</span><div class="bar"><i style="width:${w.rate || 0}%"></i></div><b>${w.rate == null ? "—" : w.rate + "%"}</b></div>`).join("");
  return `<article class="card">
    <div><b>定着率の推移</b><span class="note" style="display:block">7日以上あけた復習で覚えていた割合（週ごと）</span></div>
    ${rows}
    ${ws.every((w) => w.rate == null) ? `<p class="note" style="margin:0">復習の間隔が7日を超えると集まり始めます。</p>` : ""}
  </article>`;
}
function badgesHTML() {
  const got = habit().badges || {};
  const list = S.badgeStatus(badgeCtx());
  const isOn = (b) => !!got[b.id] || b.done;
  const n = list.filter(isOn).length;
  // 獲得したもの → 次に近いもの3つ（進み具合の大きい順）。残りは折りたたむ
  const rest = list.filter((b) => !isOn(b)).sort((a, b) => b.cur / b.goal - a.cur / a.goal);
  const card = (b) => {
      const on = !!got[b.id] || b.done;
      return `<div class="badge${on ? " on" : ""}${badgeNew.has(b.id) ? " new" : ""}">
        <span class="bdg" aria-hidden="true">${on ? '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M6 12.5l4 4 8-9"/></svg>' : ""}</span>
        <span class="grow"><b>${esc(b.name)}</b>${badgeNew.has(b.id) ? ' <span class="chip used">新しい</span>' : ""}<span class="note" style="display:block">${esc(b.desc)}${on ? (got[b.id] ? `（${esc(got[b.id].slice(5).replace("-", "/"))}）` : "") : `（${b.cur} / ${b.goal}）`}</span></span>
      </div>`;
  };
  return `<article class="card">
    <div class="row between"><b>実績バッジ</b><span class="note">${n} / ${list.length}</span></div>
    <div class="badges">${list.filter(isOn).map(card).join("")}${rest.slice(0, 3).map(card).join("")}</div>
    ${rest.length > 3 ? `<details><summary class="note">ほかのバッジ（${rest.length - 3}）</summary><div class="badges" style="margin-top:8px">${rest.slice(3).map(card).join("")}</div></details>` : ""}
  </article>`;
}
function toggleFive() {
  if (!loaded) return;
  const d = habitDay();
  d.f = d.f ? 0 : 1;
  checkCleared();
}
const RING_R = [70, 54, 38];
function ringsSvg(r, size) {
  const parts = [["w", "var(--accent)"], ["s", "var(--easy)"], ["t", "var(--stress)"]].map(([k, c], i) => {
    const R = RING_R[i], C = 2 * Math.PI * R, p = Math.max(0, Math.min(1, r[k].p));
    return `<circle cx="80" cy="80" r="${R}" style="stroke:var(--line)"/>` +
      (p > 0 ? `<circle cx="80" cy="80" r="${R}" style="stroke:${c}" stroke-dasharray="${(C * p).toFixed(1)} ${C.toFixed(1)}"/>` : "");
  }).join("");
  const label = `単語 ${Math.round(r.w.p * 100)}%、シャドーイング ${Math.round(r.s.p * 100)}%、会話 ${Math.round(r.t.p * 100)}%`;
  return `<svg class="rings" width="${size}" height="${size}" viewBox="0 0 160 160" role="img" aria-label="${label}"><g transform="rotate(-90 80 80)" fill="none" stroke-linecap="round" stroke-width="12">${parts}</g></svg>`;
}
function weekDotsHTML(week) {
  return `<div class="wkdots">${week.map((x) => {
    const lbl = x.state === "today" || (x.state === "done" && x.date === S.ymd()) ? "今日" : x.dow;
    const txt = { done: "済み", rest: "お休み券", miss: "休み", today: "まだ", none: "記録前" }[x.state];
    return `<div class="wkd"><span class="dot ${x.state}" title="${x.date} ${txt}"><span class="sr">${x.date} ${txt}</span>${x.state === "rest" ? "休" : ""}</span><span class="note">${lbl}</span></div>`;
  }).join("")}</div>`;
}
/* ---------- ながら聞き（v0.34.0） ----------
   アプリの外（ポッドキャストなど）で聞いた時間と、分かった割合を自分で記録する。番組の一覧・再生・書き起こしはアプリに入れない。
   記録は settings.listen（週ごとの合計と、月1回の確認）と、その日の habit.days[日].l（分。カレンダーの印）。今日のリングには数えない。費用なし */
let lsForm = null; // 記録の入力中：{ min, rate, title, test }
const listenSt = () => (st().listen = st().listen || {});
function listenClick(b) {
  const k = b.dataset.ls;
  if (k === "open") { const last = listenSt().last || {}; lsForm = { min: last.min || 15, rate: null, title: last.title || "", test: false }; }
  else if (k === "cancel") lsForm = null;
  else if (!lsForm) return;
  else if (k === "min") lsForm.min = +b.dataset.v;
  else if (k === "rate") lsForm.rate = +b.dataset.v;
  else if (k === "test") lsForm.test = !lsForm.test;
  else if (k === "save") {
    const t = $("ls-title"); lsForm.title = t ? t.value : lsForm.title;
    if (lsForm.test && lsForm.rate == null) { showBanner("確認として記録するときは、分かった割合も選んでください。"); return; }
    const today = S.ymd();
    S.listenAdd(listenSt(), lsForm, today);
    const d = habitDay(); d.l = (d.l || 0) + Math.max(1, Math.min(180, lsForm.min));
    lsForm = null;
    saveSettings();
    showBanner("聞いた時間を記録しました。");
  }
  if (k !== "save") { const t = $("ls-title"); if (t && lsForm) lsForm.title = t.value; }
  renderToday();
}
function listenFormHTML() {
  return lsForm ? `<div style="display:flex;flex-direction:column;gap:8px">
      <span class="note">聞いた時間</span>
      <div class="seg" role="group">${S.LISTEN_MIN.map((m) => `<button data-ls="min" data-v="${m}" aria-pressed="${lsForm.min === m}">${m}分</button>`).join("")}</div>
      <span class="note">分かった割合（だいたいで）</span>
      <div class="seg" role="group">${S.LISTEN_RATES.map(([r, t]) => `<button data-ls="rate" data-v="${r}" aria-pressed="${lsForm.rate === r}">${t}</button>`).join("")}</div>
      <input id="ls-title" class="textin" maxlength="60" placeholder="番組・回（任意）例：6 Minute English" value="${esc(lsForm.title)}">
      <label style="display:flex;gap:8px;align-items:flex-start"><input type="checkbox" data-ls="test" style="margin-top:3px" ${lsForm.test ? "checked" : ""}><span class="note">初めて聞く回を、字幕なしで聞いた（月1回の確認として残す）</span></label>
      <div class="row"><button class="btn primary" data-ls="save">記録する</button><button class="btn" data-ls="cancel">やめる</button></div>
    </div>` : `<button class="btn" data-ls="open">🎧 聞いたら記録する</button>`;
}
function listenCardHTML(today) {
  const l = st().listen || {};
  const ws = S.listenWeeks(l, 4, today), cur = ws[ws.length - 1];
  const RATE = Object.fromEntries(S.LISTEN_RATES);
  const tested = S.listenTestedThisMonth(l, today);
  const maxMin = Math.max(140, ...ws.map((w) => w.min));
  const rows = ws.map((w) => `<div class="trend"><span class="note">${+w.week.slice(5, 7)}/${+w.week.slice(8)}〜</span><div class="bar"><i style="width:${Math.round((w.min / maxMin) * 100)}%"></i></div><b>${w.min}分</b></div>`).join("");
  const tests = (l.tests || []).slice(0, 6);
  return `<article class="card listen" style="gap:8px">
    <div class="row between"><b>🎧 ながら聞き</b><span class="note">今週 ${cur.min}分${cur.n ? `（${cur.n}回${cur.avg != null ? `・平均 ${RATE[cur.avg] || cur.avg + "%"}` : ""}）` : ""}</span></div>
    <p class="note" style="margin:0">ポッドキャストなど、アプリの外で聞いた分です。記録は「今日」の画面から。今日のリングには数えません。</p>
    ${rows}
    <div><b style="font-size:14px">月1回の確認</b><span class="note" style="display:block">初めて聞く回を字幕なしで聞いて、分かった割合を残します。${tested ? "今月は記録済みです。" : "今月はまだです。"}</span></div>
    ${tests.length ? tests.map((t) => `<p class="note" style="margin:0">${t.d.slice(5).replace("-", "/")}　<b>${esc(RATE[t.rate] || t.rate + "%")}</b>${t.title ? `　${esc(t.title)}` : ""}</p>`).join("") : ""}
  </article>`;
}
function renderToday() {
  const v = $("view-today");
  if (!v) return;
  if (!loaded) { v.innerHTML = emptyCard("読み込んでいます", ""); return; }
  checkBadges(false); // フレーズ帳の保存など、学習の記録以外で条件を満たしたものもここで拾う
  const today = S.ymd(), h = habit(), d = h.days[today] || {};
  const r = todayRings(), sc = S.habitScan(h, today), week = S.habitWeek(h, today, sc);
  const five = !!d.f, done = !!d.c;
  // 次にやること：5分だけモードは途中のもの（なければ単語から）、ふだんは単語 → シャドーイング → 会話の順に、まだ満タンでないもの
  const nextKey = five && !done ? S.habitFiveNext(d, r) : ["w", "s", "t"].find((k) => r[k].p < 1) || null;
  const NEXT = {
    w: { tab: "study", title: r.w.done ? "単語を続ける" : "単語から始める", sub: `残り ${r.w.total - r.w.done}語` },
    s: { tab: "shadow", title: r.s.done ? "シャドーイングを続ける" : "シャドーイングを始める", sub: `残り ${r.s.total - r.s.done}文` },
    t: { tab: "talk", title: "会話を1つ練習する", sub: "場面を選んで、振り返りまで" },
  };
  const restNote = five ? "どれか1つでOK" : "";
  const legend = [
    ["w", "単語", "var(--accent)", r.w.total ? `${r.w.done} / ${r.w.total}語` : "今日の分はありません", restNote],
    ["s", "シャドーイング", "var(--easy)", r.s.total ? `${r.s.done} / ${r.s.total}文` : "今日の分はありません", restNote],
    ["t", "会話", "var(--stress)", `${r.t.done} / ${r.t.total}回`, restNote],
  ].map(([k, name, c, det, extra]) => (extra = r[k].total ? extra : "", `<div class="lg"><span class="sw" style="background:${c}"></span><span class="grow"><b>${name}</b><span class="note">${det}${r[k].p >= 1 && r[k].total ? "　済み" : ""}${extra ? `（${extra}）` : ""}</span></span></div>`)).join("");
  const after = sc.todayDone ? "今日の分は終わりました" : sc.run > 0 ? `今日を終えると ${sc.run + 1}日連続になります` : "今日を終えると1日目になります";
  const cleared = done ? `<article class="card cleared">
      <h2>${five ? "今日の分（5分だけ）、達成しました" : "今日の30分、達成しました"}</h2>
      <p class="note" style="margin:0">${sc.current}日連続になりました</p>
      <div class="sumgrid">
        <div><span class="note">新しい単語</span><b>${d.n || 0}語</b></div>
        <div><span class="note">単語の復習</span><b>${Math.max(0, (d.w || 0) - (d.n || 0))}回</b></div>
        <div><span class="note">シャドーイング</span><b>${d.s || 0}文</b></div>
        <div><span class="note">会話</span><b>${d.t || 0}回</b></div>
      </div>
    </article>` : "";
  const nextBtn = nextKey
    ? `<button class="btn ${done ? "" : "primary "}nextbtn" data-today-go="${NEXT[nextKey].tab}"><span>${done ? "続けるなら：" : ""}${NEXT[nextKey].title}</span><small>${NEXT[nextKey].sub}</small></button>`
    : `<button class="btn primary nextbtn" data-today-go="quiz"><span>時間があれば練習</span><small>瞬間作文・ディクテーション・今週のまとめ</small></button>`;
  v.innerHTML = `<div class="today">
    <div class="today-side">
    <article class="card streak">
      <div class="row between" style="align-items:flex-end">
        <div class="row" style="align-items:baseline;gap:6px"><span class="streak-n">${sc.current}</span><b>日連続</b></div>
        <div class="note" style="text-align:right;line-height:1.5">最長 ${sc.best}日<br>お休み券 残り${sc.freezeLeft}枚（今週）</div>
      </div>
      ${weekDotsHTML(week)}
      <p class="note" style="margin:0">${after}</p>
    </article>
    ${listenMiniHTML(today)}
    </div>
    <div class="today-main">
      ${cleared}
      <article class="card ringcard">
        ${ringsSvg(r, 132)}
        <div class="legend">${legend}</div>
      </article>
      ${nextBtn}
      <article class="card fiverow">
        <div class="grow"><label for="five-sw"><b>5分だけモード</b></label><span class="note" style="display:block">忙しい日は、単語・シャドーイング・会話のどれか1つを終えれば1日分にします（今日だけ）</span></div>
        <button id="five-sw" class="switch" role="switch" aria-checked="${five}" data-five><span></span></button>
      </article>
    </div>
  </div>`;
}
/* 今日の画面では、ながら聞きは記録するだけ。週ごとの記録と月1回の確認は「記録」の「あゆみ」に出す */
function listenMiniHTML(today) {
  const ws = S.listenWeeks(st().listen || {}, 1, today);
  return `<article class="card listen" style="gap:8px"><div class="row between"><b>🎧 ながら聞き</b><span class="note">今週 ${ws[ws.length - 1].min}分</span></div>${listenFormHTML()}</article>`;
}
/* あゆみ（v0.41.0）：カレンダー・定着率・ながら聞き・バッジ。以前は「今日」にあった */
function logHTML() {
  if (!loaded) return emptyCard("読み込んでいます", "");
  const today = S.ymd(), h = habit(), sc = S.habitScan(h, today), wk = S.weekOf(today);
  const days = Object.entries(sc.states).filter(([dt, x]) => dt >= wk && x === "done").length + (sc.todayDone ? 1 : 0);
  return `<div class="statrow">
      <div class="card mini"><span class="note">連続</span><b>${sc.current}日</b><span class="note">最長 ${sc.best}日</span></div>
      <div class="card mini"><span class="note">今週の学習日</span><b>${days}日</b><span class="note">お休み券 残り${sc.freezeLeft}枚</span></div>
    </div>
    ${calendarHTML(h, today, sc)}
    ${retentionTrendHTML(today)}
    ${listenCardHTML(today)}
    ${badgesHTML()}
    <p class="note" style="margin:0">1日分の数え方：3つのリングが埋まる日、または5分だけモードでどれか1つのリングを埋めた日。休んだ日は、週に1枚のお休み券を自動で使い、連続日数は切れません（増えもしません）。</p>`;
}
function renderLog() { checkBadges(false); if ($("list-log")) $("list-log").innerHTML = logHTML(); }

/* ---------- 起動 ---------- */
async function load() {
  // 直結の4択の表（端末に無くても学習は続けられるので、失敗しても止めない）
  const [d, tbl] = await Promise.all([api("state"), fetch("/seed/direct.json").then((r) => (r.ok ? r.json() : {})).catch(() => ({}))]);
  data = d; direct = tbl || {};
  // フレーズ帳の表現は、シャドーイングの会話文として出題する（新しい文より先に出るよう order を小さく）
  data.phrases = d.phrases || [];
  data.stories = d.stories || []; data.storyTopics = d.storyTopics || []; // 持ちネタ（v0.33.0）
  data.cards.compose = data.cards.compose || {}; data.cards.dict = data.cards.dict || {};
  data.sentences = [...(d.sentences || []), ...data.phrases.map(phraseToSentence)];
  data.settings = { ...defaults, ...(d.settings || {}) };
  // v0.20.0：新しい単語の初期値を10語から5語に。以前の初期値のままの人だけ一度だけ直す（自分で変えた人はそのまま）
  if (!st().wordPlan) {
    if (st().newPerDay === 10) { st().newPerDay = 5; showBanner("単語の覚え方を変えました：新しい単語は1日5語に（設定で変えられます）。意味は4択で答え、一度覚えた単語は日本語から英語を言う練習になります。"); }
    st().wordPlan = 2; saveSettings();
  }
  // v0.21.0：覚えた単語の復習に「聞いて意味を選ぶ」を混ぜる。一度だけお知らせする
  if (st().wordPlan < 3) {
    if (Object.keys(data.cards.word || {}).length) showBanner("覚えた単語の復習に「聞いて意味を選ぶ」練習を足しました。文字を見ずに単語や例文を聞いて、意味を4択で選びます。");
    st().wordPlan = 3; saveSettings();
  }
  if (!st().instanceId) { // 将来、匿名でフィードバックを集めるときに使うランダムなID（個人情報とは結び付かない）
    st().instanceId = (crypto.randomUUID ? crypto.randomUUID() : String(Math.random()).slice(2) + Date.now());
    saveSettings();
  }
  loaded = true;
  scenes = null; // 共通の教材の場面を読み直す
  maybeAskShare();
  buildWordQueue(); buildSentenceQueue();
  // 続ける仕組み：古い日の記録をまとめて、settings を大きくしない
  { const h = habit(), n = Object.keys(h.days).length; S.habitFold(h, S.ymd()); if (Object.keys(h.days).length !== n) saveSettings(); }
  renderToday();
  renderStudy();
  if (!$("view-shadow").hidden) renderShadow();
  rerenderPanels();
  counts();
}
renderToday();
renderStudy();
refreshOutputs();
load().then(() => { checkTemplate(false); return pullContent(true); }).catch((e) => { if (e.message !== "auth") { loaded = true; showBanner("データを読み込めませんでした。ページを開き直してください。"); renderStudy(); } });
/* 別の端末で学習したあとに戻ってきたら読み直す（スマホとPCの同期） */
/* ---------- 新しい版の確認 ----------
   iPhone の Chrome は、タブを開き直してもページを読み込み直さず、前の画面をそのまま出すことがある。
   起動時と画面に戻ったときに、サーバーの app.js の版を確かめ、新しければ「更新」を出す（5分に1回まで） */
let verCheckedAt = 0;
async function checkUpdate() {
  if (Date.now() - verCheckedAt < 5 * 60 * 1000) return;
  verCheckedAt = Date.now();
  try {
    const t = await (await fetch("/app.js", { cache: "no-store" })).text();
    const m = t.match(/const APP_VERSION = "([^"]+)"/);
    if (!m || m[1] === APP_VERSION) return;
    const bar = $("update");
    $("update-text").textContent = `新しい版（v${m[1]}）があります。いまは v${APP_VERSION} です。`;
    bar.hidden = false;
  } catch (e) {}
}
$("update-btn").onclick = () => { if (!micBusy()) location.reload(); };
checkUpdate();

document.addEventListener("visibilitychange", () => {
  if (document.visibilityState !== "visible") {
    // 録音中にほかのアプリへ切り替えたら、録音を打ち切って結果を受け取る（戻ったときに固まらないように）
    if (abortRec) abortRec();
    return;
  }
  // 戻ったときは、止まっている可能性のある AudioContext を捨てる（次のタップで作り直す）
  if (audioCtx && !micBusy()) resetOutput();
  checkUpdate();
  if (loaded && !micBusy() && !quiz && !revealed && !sResult && !talk) load().catch(() => {});
});
// 戻る・タブ復元でメモリ上の画面が出たとき（bfcache）も確かめる
window.addEventListener("pageshow", (e) => { if (e.persisted) { verCheckedAt = 0; checkUpdate(); } });
})();
