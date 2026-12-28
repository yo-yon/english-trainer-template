/* お手本の口の動き（v0.42.0）。Azure の読み上げが返す口の形の番号（viseme ID、0〜21）と時刻から、口の絵を動かす。
   絵は2つ：正面の唇と、横から見た断面（舌の位置）。どちらも自作で、口の形は PHONEME_GUIDE の説明に合わせた目安。
   番号と音の対応：Microsoft Learn「Get facial position with viseme」（2026-12-26 確認）
   ブラウザと Node のテストで共用 */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.MOUTH = factory();
})(typeof self !== "undefined" ? self : this, function () {
  /* 形：open 口の開き(0〜1)、wide 横に引く(1)〜すぼめる(-1)、teeth 上の歯の見え方(0〜1)、bite 上の歯を下唇に当てる(0〜1)、
     tip 舌先・mid 舌の中ほど・back 舌の奥（断面図の座標 [x, y]。左が唇、上が上あご） */
  const F = (open, wide, teeth, tip, mid, back, bite = 0, show = 0) => ({ open, wide, teeth, tx: tip[0], ty: tip[1], mx: mid[0], my: mid[1], bx: back[0], by: back[1], bite, show });
  const SHAPES = {
    rest: F(0, 0, 0, [57, 76], [84, 66], [112, 66]),
    ah: F(0.38, 0, 0.35, [58, 86], [84, 74], [112, 70]),        // ʌ・ə
    ae: F(0.72, 0.5, 0.8, [58, 96], [80, 86], [112, 84]),       // æ
    aa: F(0.95, -0.1, 0.3, [62, 100], [88, 92], [118, 80]),     // ɑ
    ao: F(0.7, -0.55, 0.1, [66, 96], [90, 86], [120, 70]),      // ɔ
    eh: F(0.5, 0.35, 0.6, [57, 88], [80, 70], [112, 74]),       // ɛ
    uh: F(0.28, -0.5, 0.1, [66, 86], [92, 72], [118, 58]),      // ʊ
    er: F(0.3, -0.35, 0.3, [68, 62], [90, 76], [116, 62]),      // ɝ・ɚ
    iy: F(0.2, 0.9, 0.8, [57, 80], [78, 54], [108, 66]),        // i・j
    ih: F(0.28, 0.45, 0.6, [57, 82], [80, 61], [110, 68]),      // ɪ
    uw: F(0.14, -1, 0, [70, 84], [96, 66], [120, 51]),          // u・w
    r: F(0.2, -0.6, 0.3, [69, 60], [90, 76], [116, 62]),
    l: F(0.34, 0.1, 0.5, [60.5, 59.5], [82, 69], [114, 68], 0, 1),
    s: F(0.1, 0.6, 1, [60, 64], [80, 62], [110, 70]),
    sh: F(0.18, -0.65, 0.9, [66, 62], [84, 55], [110, 66]),
    th: F(0.2, 0.15, 0.7, [48, 69.5], [78, 70], [110, 72], 0, 1),
    f: F(0.08, 0.1, 0.6, [58, 78], [84, 70], [112, 70], 1),
    t: F(0.18, 0.25, 0.8, [60.5, 59], [82, 66], [112, 70]),
    k: F(0.3, 0.1, 0.4, [60, 84], [90, 64], [118, 46.5]),
    p: F(0, 0, 0, [57, 78], [84, 70], [112, 70]),
  };
  /* viseme ID → 形。2つあるものは、はじめの形から終わりの形へ動く二重母音 */
  const VISEMES = [["rest"], ["ah"], ["aa"], ["ao"], ["eh"], ["er"], ["iy"], ["uw"], ["ao", "uw"], ["aa", "uw"], ["ao", "iy"], ["aa", "iy"],
    ["ah"], ["r"], ["l"], ["s"], ["sh"], ["th"], ["f"], ["t"], ["k"], ["p"]];
  /* 発音記号 → 形（音ごとの説明に出す止まった絵。番号では区別できない音もここでは分ける） */
  const PH = { "i": "iy", "ɪ": "ih", "j": "iy", "eɪ": ["eh", "iy"], "ɛ": "eh", "æ": "ae", "ɑ": "aa", "ɔ": "ao", "ʊ": "uh", "oʊ": ["ao", "uw"], "u": "uw", "w": "uw", "ju": ["iy", "uw"],
    "ʌ": "ah", "ə": "ah", "aɪ": ["aa", "iy"], "aʊ": ["aa", "uw"], "ɔɪ": ["ao", "iy"], "ɝ": "er", "ɚ": "er", "p": "p", "b": "p", "m": "p", "t": "t", "d": "t", "n": "t", "k": "k", "g": "k", "ŋ": "k",
    "f": "f", "v": "f", "θ": "th", "ð": "th", "s": "s", "z": "s", "ʃ": "sh", "ʒ": "sh", "tʃ": "sh", "dʒ": "sh", "l": "l", "r": "r", "h": "ah" };
  const NASAL = new Set(["m", "n", "ŋ"]);
  const keysOf = (k) => [].concat(k);
  /** 音の形（1つか2つ）。r の付く母音（ɪr・ɛr など）は、母音の形から r の形へ */
  const phonemeShapes = (ph) => {
    if (PH[ph]) return keysOf(PH[ph]).map((k) => SHAPES[k]);
    const base = /r$/.test(ph || "") ? PH[ph.slice(0, -1)] : null;
    return base ? [SHAPES[keysOf(base)[0]], SHAPES.r] : null;
  };

  /* 音1つ分の動き（v0.44.0）。段階 { p 形, ms とどまる時間, cap 説明, touch 舌や唇が付く点, air 息の出口（mouth・nose） } の並び。
     時間は見て分かるように、実際の発音よりずっと遅くしてある。key：止まっているときに見せる段階（その音の決め手の形） */
  const TOUCH = { tip: [61, 58], back: [118, 47.5], teeth: [51, 69.5], lip: [47, 73.5], lips: [36, 74] };
  const st = (p, ms, cap, x = {}) => ({ p, ms, cap, ...x });
  function phonemeMotion(ph) {
    const sh = phonemeShapes(ph);
    if (!sh) return null;
    const s = sh[0], ah = SHAPES.ah, M1 = { air: "mouth" }, N1 = { air: "nose" };
    const at = (x) => ({ touch: TOUCH[x] });
    const seq = (key, ...steps) => ({ key, steps });
    if ("pb".includes(ph)) return seq(1, st(SHAPES.ah, 350, "息を吸って用意"), st(s, 800, "唇をしっかり閉じて、息をためる", at("lips")), st(ah, 700, ph === "p" ? "パッと開いて、息を強く出す" : "声を出しながら、パッと開く", M1));
    if ("tdkg".includes(ph)) {
      const k = "kg".includes(ph), where = k ? "舌の奥を上あごの奥に付けて、息をためる" : "舌先を上の歯ぐきに付けて、息をためる";
      return seq(1, st(ah, 350, k ? "舌の奥を下げて用意" : "舌先を下げて用意"), st(s, 800, where, at(k ? "back" : "tip")), st(ah, 700, "tk".includes(ph) ? "パッと離して、息を強く出す" : "声を出しながら、パッと離す", M1));
    }
    if (ph === "tʃ" || ph === "dʒ") return seq(1, st(ah, 350, "舌先を下げて用意"), st(mix(SHAPES.t, SHAPES.sh, 0.25), 800, "舌先を歯ぐきに付けて、息をためる", at("tip")), st(SHAPES.sh, 900, ph === "tʃ" ? "少しだけ離し、せまいすき間から息を出す" : "少しだけ離し、声と息をせまいすき間から出す", M1));
    if (ph === "m") return seq(1, st(ah, 350, "口を開けて用意"), st(s, 1400, "唇を閉じたまま、鼻から声を出す", { ...at("lips"), ...N1 }));
    if (ph === "n") return seq(1, st(ah, 350, "舌先を下げて用意"), st(s, 1400, "舌先を歯ぐきに付けたまま、鼻から声を出す", { ...at("tip"), ...N1 }));
    if (ph === "ŋ") return seq(1, st(ah, 350, "舌の奥を下げて用意"), st(s, 1400, "舌の奥を上あごに付けたまま、鼻から声を出す", { ...at("back"), ...N1 }));
    if ("fv".includes(ph)) return seq(1, st(ah, 350, "口を軽く開けて用意"), st(s, 1400, ph === "f" ? "上の歯を下唇に当てたまま、息を出し続ける" : "上の歯を下唇に当てたまま、声を出し続ける", { ...at("lip"), ...M1 }));
    if ("θð".includes(ph)) return seq(1, st(ah, 350, "口を軽く開けて用意"), st(s, 1400, ph === "θ" ? "舌先を上の歯に軽く当てたまま、息を出し続ける" : "舌先を上の歯に軽く当てたまま、声を出し続ける", { ...at("teeth"), ...M1 }));
    if ("szʃʒ".includes(ph)) return seq(1, st(ah, 350, "口を軽く開けて用意"), st(s, 1400, "舌を付けずに近づけ、せまいすき間から" + ("sʃ".includes(ph) ? "息を" : "声と息を") + "出し続ける", M1));
    if (ph === "l") return seq(1, st(ah, 350, "舌先を下げて用意"), st(s, 1000, "舌先を歯ぐきに付けたまま、声を出す", at("tip")), st(ah, 600, "舌先を離して、次の音へ"));
    if (ph === "r") return seq(1, st(ah, 350, "口を軽く開けて用意"), st(s, 1000, "舌先をどこにも付けずに持ち上げて、声を出す"), st(ah, 600, "舌を下ろして、次の音へ"));
    if (ph === "w") return seq(0, st(s, 900, "唇を強くすぼめて、前に出す"), st(ah, 700, "一気に開いて、次の音へ"));
    if (ph === "j") return seq(0, st(s, 900, "舌の前を上あごに近づける（付けない）"), st(ah, 700, "舌を下ろして、次の音へ"));
    if (ph === "h") return seq(1, st(SHAPES.rest, 350, "力を抜いて用意"), st(s, 1200, "口を開けて、のどから息だけを出す", M1));
    // ɝ・ɚ は r の仲間、二重母音と r 付きの母音は2つの形をつなげて動かす
    if (sh.length > 1) return seq(1, st(SHAPES.rest, 300, "力を抜いて用意"), st(s, 900, "はじめの形。こちらを長めに"), st(sh[1], 800, sh[1] === SHAPES.r ? "止めずに、舌先を持ち上げて r の響きへ" : "止めずに、終わりの形へ動かす"));
    return seq(1, st(SHAPES.rest, 350, "力を抜いて用意"), st(s, 1400, s === SHAPES.er ? "舌先をどこにも付けずに持ち上げたまま、声を出す" : "この形のまま、声を出す"));
  }
  const MOVE = 380; // 次の形へ移る時間（ミリ秒）
  const motionLength = (m) => m.steps.reduce((s, x) => s + x.ms, 0) + MOVE * (m.steps.length - 1);
  /** 時刻 ms での { p 形, i 段階 }。形を保つ → 次へ移る、を順に。移り終わるまでは、付く点・息の印を出さない（mark） */
  function motionAt(m, ms) {
    let t = Math.max(0, ms);
    for (let i = 0; i < m.steps.length; i++) {
      const x = m.steps[i], next = m.steps[i + 1];
      if (t < x.ms || !next) return { p: x.p, i, mark: true };
      t -= x.ms;
      if (t < MOVE) return { p: mix(x.p, next.p, ease(t / MOVE)), i: i + 1, mark: false };
      t -= MOVE;
    }
  }

  const mix = (a, b, x) => { const o = {}; for (const k in a) o[k] = a[k] + (b[k] - a[k]) * x; return o; };
  const ease = (x) => (x <= 0 ? 0 : x >= 1 ? 1 : x * x * (3 - 2 * x));
  const parts = (id) => VISEMES[id] || VISEMES[0];
  const first = (id) => SHAPES[parts(id)[0]], last = (id) => SHAPES[parts(id)[parts(id).length - 1]];
  /** SDK のイベント（audioOffset は 100 ナノ秒単位）を [ミリ秒, 番号] に。時刻順にそろえ、番号の範囲外は捨てる */
  function cleanEvents(list) {
    return (list || []).map((e) => [Math.round(e.audioOffset / 10000), e.visemeId])
      .filter(([t, id]) => Number.isFinite(t) && t >= 0 && Number.isInteger(id) && id >= 0 && id < VISEMES.length).sort((a, b) => a[0] - b[0]);
  }
  /** 時刻 ms での口の形。前の形から短い時間（最大90ミリ秒）で移り、二重母音は残りの時間で動く */
  function shapeAt(ev, ms) {
    if (!ev || !ev.length || ms < ev[0][0]) return SHAPES.rest;
    let i = ev.length - 1;
    while (i > 0 && ev[i][0] > ms) i--;
    const [t, id] = ev[i], dur = i + 1 < ev.length ? ev[i + 1][0] - t : 200, at = ms - t;
    const ramp = Math.max(1, Math.min(90, dur * 0.7)), from = i ? last(ev[i - 1][1]) : SHAPES.rest;
    if (at < ramp) return mix(from, first(id), ease(at / ramp));
    return parts(id).length > 1 ? mix(first(id), last(id), ease((at - ramp) / Math.max(1, dur - ramp))) : first(id);
  }

  const n = (x) => Math.round(x * 10) / 10;
  let uid = 0;
  /** 正面の唇 */
  function frontSVG(p) {
    const cx = 60, cy = 46, W = 27 + p.wide * 9, H = p.open * 22, lt = 6 + Math.max(0, -p.wide) * 3, id = "mc" + (++uid % 1000);
    const lip = (h, w, up) => `C ${n(cx - w * 0.55)} ${n(cy - h * 1.3)} ${n(cx - 6)} ${n(cy - h * 1.05 - up)} ${cx} ${n(cy - h * 1.05 + up * 0.3)} C ${n(cx + 6)} ${n(cy - h * 1.05 - up)} ${n(cx + w * 0.55)} ${n(cy - h * 1.3)} ${n(cx + w)} ${cy}`;
    const outer = `M ${n(cx - W - 5)} ${cy} ${lip(H + lt, W + 5, 2)} C ${n(cx + W * 0.6)} ${n(cy + (H + lt + 2) * 1.35)} ${n(cx - W * 0.6)} ${n(cy + (H + lt + 2) * 1.35)} ${n(cx - W - 5)} ${cy} Z`;
    const inner = `M ${n(cx - W)} ${cy} ${lip(H, W, 0)} C ${n(cx + W * 0.6)} ${n(cy + H * 1.33)} ${n(cx - W * 0.6)} ${n(cy + H * 1.33)} ${n(cx - W)} ${cy} Z`;
    const teethH = Math.min(9, H * 1.1) * p.teeth;
    return `<svg viewBox="0 0 120 92" aria-hidden="true"><path class="m-lip" d="${outer}"/>${H > 0.6
      ? `<clipPath id="${id}"><path d="${inner}"/></clipPath><path class="m-in" d="${inner}"/><g clip-path="url(#${id})"><ellipse class="m-tg" cx="${cx}" cy="${n(p.show > 0.5 ? cy - H + teethH + 7 : cy + H * 1.02)}" rx="${n(W * (p.show > 0.5 ? 0.42 : 0.62))}" ry="${n(p.show > 0.5 ? 7 : Math.max(2, H * 0.45))}"/><rect class="m-th" x="${n(cx - W)}" y="${n(cy - H - 3)}" width="${n(W * 2)}" height="${n(teethH + 3)}"/></g>`
      : `<path class="m-line" d="M ${n(cx - W)} ${cy} Q ${cx} ${cy + 2} ${n(cx + W)} ${cy}"/>`}${p.bite > 0.3 ? `<rect class="m-th" opacity="${n(p.bite)}" x="${n(cx - W * 0.72)}" y="${n(cy - 3.5)}" width="${n(W * 1.44)}" height="7" rx="3"/>` : ""}</svg>`;
  }
  /** 横からの断面（左を向いている）。舌と上あごの近さを見る */
  function sideSVG(p, { touch = null, air = "" } = {}) {
    const j = p.open * 17, pr = Math.max(0, -p.wide) * 8, bite = p.bite;         // j 下あごの下がり、pr 唇の突き出し
    const ly = n(76 + j - bite * 4), lx = n(41 - pr + bite * 4), closed = p.open < 0.03 ? 1 : 0;
    const upper = `M 60 10 C 50 18 36 30 27 41 C 25 46 33 47 37 48 C 40 53 ${n(38 - pr)} 57 ${n(36 - pr)} 62 C ${n(34 - pr)} ${n(70 + closed * 2)} ${n(42 - pr)} ${n(73 + closed * 2)} 48 68 L 50 56 C 56 56 58 56 61 57 C 66 50 72 44 84 42 C 100 39 116 41 126 48 C 134 54 137 64 134 72 C 131 74 129 71 128 67 C 126 60 121 53 112 50`;
    const lower = `M 50 ${n(80 + j)} L 48 ${n(75 + j)} C ${n(44 - pr)} ${n(70 + j + bite * 1 - closed * 0)} ${n(lx - 6)} ${n(ly - 3)} ${n(lx - 6)} ${n(ly + 3)} C ${n(lx - 5)} ${n(84 + j)} ${n(42 - pr * 0.3)} ${n(85 + j)} 41 ${n(91 + j)} C 37 ${n(100 + j)} 42 ${n(112 + j * 0.8)} 60 ${n(114 + j * 0.6)} C 84 ${n(118 + j * 0.3)} 110 122 122 134`;
    const base = 100 + j * 0.7;
    // 舌：あごの底 → 舌の裏 → 丸い舌先 → 中ほど → 奥
    const ux = 72 + (p.tx - 58) * 0.25;
    const tongue = `M ${n(ux)} ${n(base + 2)} C ${n(ux - 1)} ${n(base - 8)} ${n(p.tx + 8)} ${n(p.ty + 13)} ${n(p.tx + 1.5)} ${n(p.ty + 6)} C ${n(p.tx - 2)} ${n(p.ty + 4)} ${n(p.tx - 2.5)} ${n(p.ty - 0.5)} ${n(p.tx + 2)} ${n(p.ty - 0.5)} C ${n(p.tx + 9)} ${n(p.ty + (p.my - p.ty) * 0.2)} ${n(p.mx - 10)} ${n(p.my)} ${n(p.mx)} ${n(p.my)} C ${n(p.mx + 11)} ${n(p.my)} ${n(p.bx - 11)} ${n(p.by)} ${n(p.bx)} ${n(p.by)} C ${n(p.bx + 15)} ${n(p.by + 2)} 134 96 126 122 C 108 118 88 ${n(base + 14)} ${n(ux)} ${n(base + 2)} Z`;
    return `<svg viewBox="8 4 146 132" aria-hidden="true"><path class="m-back" d="M 60 10 L 148 10 L 148 134 L 122 134 L 60 ${n(114 + j * 0.6)} Z"/><path class="m-cav" d="M 48 60 C 62 52 72 44 84 42 C 100 39 116 41 126 48 C 134 54 140 66 142 80 L 144 134 L 122 134 C 110 122 84 ${n(118 + j * 0.3)} 60 ${n(112 + j * 0.6)} L 48 ${n(78 + j)} Z"/><path class="m-tg" d="${tongue}"/><path class="m-skin" d="${upper}"/><path class="m-skin" d="${lower}"/><path class="m-th" d="M 48 56 L 55.5 56 L 52.5 69 L 49 69 Z"/><path class="m-th" d="M 48.5 ${n(75 + j)} L 52.5 ${n(75 + j)} L 56 ${n(88 + j)} L 48.5 ${n(88 + j)} Z"/>${touch ? `<circle class="m-touch" cx="${touch[0]}" cy="${touch[1]}" r="6"/>` : ""}${air ? `<path class="m-air" d="${air === "nose" ? "M 31 52 L 21 61 M 28 61 L 21 61 L 21 54" : `M ${n(30 - pr)} ${n(75 + j / 2)} L ${n(15 - pr * 0.4)} ${n(75 + j / 2)} M ${n(20 - pr * 0.4)} ${n(70 + j / 2)} L ${n(15 - pr * 0.4)} ${n(75 + j / 2)} L ${n(20 - pr * 0.4)} ${n(80 + j / 2)}`}"/>` : ""}</svg>`;
  }
  return { SHAPES, VISEMES, PH, NASAL, phonemeShapes, phonemeMotion, motionAt, motionLength, cleanEvents, shapeAt, frontSVG, sideSVG, mix };
});
