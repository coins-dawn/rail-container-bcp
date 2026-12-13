// 画面: 左ペインにシミュレーション条件・通常の経路・リスク地点（代替経路を見るときはペインごと代替経路に）、地図の下に時刻のつまみ
"use strict";

// view: 左ペインの画面（detail: 条件・通常の経路・リスク地点、plan: 代替経路）
// scen: 雨のシナリオ（SCEN の番号）、R: その雨のデータ、t: 降雨シミュレーションの時刻（当日 0 時からの分）
// stops: リスク地点 = 列車が通るころの雨で止まる見込みの区間（S.groups の番号、経路の順）。focus: そのうち選んでいる 1 つ
// plans: 区間ごとの代替経路（区間の番号 → buildPlans の結果）。res: いま見ている代替経路
const S = { trip: null, geo: null, view: "detail", scen: 0, R: null, t: 0, prof: [], sections: [], groups: [], stops: [], focus: null, plans: {}, res: null, planSel: 0 };
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const CLS = { 1: "0.5m 未満", 2: "0.5〜3m", 3: "3m 以上" };
const FCOL = { 1: "#e9c46a", 2: "#f4a261", 3: "#d62828", 4: "#8a5a2b" };  // 4: 土砂災害警戒区域（線路の上）
// 色の役目: 赤は「止まる見込み」（リスク地点・止まる区間の列車・代替経路の印）だけ。3m 以上の浸水はハザードマップの浸水の色（ピンク〜紫）に寄せた赤紫、土砂は茶
const RISK_COL = "#d62828";
const FL3_COL = "#c2188b";
const NONE_COL = "#6c757d";  // 代わりのトラックの、緊急輸送道路・重要物流道路でない所
const TRAIN_COL = { dry: "#0b7285", wet: "#1c7ed6", stop: "#d62828" };  // 地図の列車: 雨なし・雨の中・止まる見込みの区間
// 地図の文字。OpenFreeMap の文字のデータにある書体を指定する（既定の Open Sans は無く、英数字が出ない）
const FONT = ["Noto Sans Regular"];

// サンプル: 発・着・出発の時間帯
const SAMPLES = [
  { label: "福岡タ → 東京タ", from: "9019", to: "4505", band: 2 },
  { label: "東京タ → 福岡タ", from: "4505", to: "9019", band: 3 },
  { label: "札幌タ → 東京タ", from: "1525", to: "4505", band: 2 },
  { label: "名古屋タ → 福岡タ", from: "5410", to: "9019", band: 1 },
];
// 出発の時間帯（分）。夜は 20 時〜翌 5 時
const BANDS = [{ n: "朝", a: 300, b: 600 }, { n: "昼", a: 600, b: 960 }, { n: "夕方", a: 960, b: 1200 }, { n: "夜", a: 1200, b: 1740 }];
function inBand(o, b) { const m = ((o % 1440) + 1440) % 1440; return (m >= b.a && m < b.b) || (m + 1440 >= b.a && m + 1440 < b.b); }
// 時間帯の中で、所要時間のいちばん短い列車（同じなら早く出るもの）
function pickTrip(list, b) {
  const m = (r) => { const v = ((r.o % 1440) + 1440) % 1440; return v < b.a ? v + 1440 : v; };
  return list.filter((r) => inBand(r.o, b)).reduce((x, r) => (!x || r.h - r.o < x.h - x.o || (r.h - r.o === x.h - x.o && m(r) < m(x)) ? r : x), null);
}

// ------------------------------------------------------------------ 入力
function optionsFrom() {
  const has = DATA.stations.filter((s) => s.cargo);
  $("from").innerHTML = `<option value="">選んでください</option>` + has.map((s) => `<option value="${s.c}">${esc(s.n)}${s.k !== "station" ? "（拠点）" : ""}</option>`).join("");
}
async function optionsTo() {
  const f = $("from").value, keep = $("to").value;
  $("to").innerHTML = ""; $("band").innerHTML = "";
  if (!f) return;
  const r = await routesFrom(f);
  const dests = Object.keys(r).sort((a, b) => sName(a).localeCompare(sName(b), "ja"));
  $("to").innerHTML = `<option value="">選んでください（${dests.length} 駅）</option>` + dests.map((c) => `<option value="${c}">${esc(sName(c))}</option>`).join("");
  // 発の駅を選び直しても、そこから行ける着の駅ならそのまま残す
  if (keep && r[keep]) { $("to").value = keep; await optionsBand(); }
}
// 発・着・出発がそろわないときは、前の結果を消して、地図のピンを選んだ駅に合わせる
function clearResult() {
  if (S.trip) {
    planJob++; stopPlay();
    Object.assign(S, { trip: null, geo: null, view: "detail", prof: [], sections: [], groups: [], stops: [], focus: null, plans: {}, res: null, planSel: 0 });
    show("v-empty"); $("sim").hidden = true;
    drawSim();
  }
  drawMap(); legend();
}
// 左ペインで選んだときは、S・G のピンが地図の見える所に入るように動かす（地図で押したときは動かさない）
function showPins() {
  if (!map) return;
  const ll = [$("from").value, $("to").value].filter(Boolean).map((c) => [DATA.byCode[c].lon, DATA.byCode[c].lat]);
  if (!ll.length) return;
  const el = map.getContainer(), pad = fitPad(80, 60);
  const seen = (p) => { const q = map.project(p); return q.x > pad.left - 50 && q.x < el.clientWidth - 30 && q.y > 70 && q.y < el.clientHeight - pad.bottom + 50; };
  if (ll.every(seen)) return;
  const b = ll.reduce((bb, p) => bb.extend(p), new maplibregl.LngLatBounds(ll[0], ll[0]));
  map.fitBounds(b, { padding: pad, duration: 600, maxZoom: ll.length > 1 ? 8 : Math.max(map.getZoom(), 5.5) });
}
// 地図の駅から選んだとき（地図は、経路が出るときだけ動かす）
async function setFrom(c) { $("from").value = c; await optionsTo(); autoRun({ pins: false }); }
async function setTo(c) { $("to").value = c; await optionsBand(); autoRun({ pins: false }); }
// 出発の時間帯。列車の無い時間帯は選べない。前に選んでいた時間帯に列車があればそのまま、無ければ夜→夕方→昼→朝の順に
async function optionsBand() {
  const f = $("from").value, t = $("to").value, keep = $("band").value;
  $("band").innerHTML = "";
  if (!f || !t) return;
  const list = (await routesFrom(f))[t] || [];
  const ok = BANDS.map((b) => !!pickTrip(list, b));
  $("band").innerHTML = BANDS.map((b, i) => `<option value="${i}" ${ok[i] ? "" : "disabled"}>${b.n}${ok[i] ? "" : "（列車なし）"}</option>`).join("");
  const pref = [keep === "" ? -1 : +keep, 3, 2, 1, 0].find((i) => i >= 0 && ok[i]);
  if (pref !== undefined) $("band").value = String(pref);
}
async function bandTrip() {
  const list = (await routesFrom($("from").value))[$("to").value] || [];
  return pickTrip(list, BANDS[+$("band").value]);
}

// ------------------------------------------------------------------ 画面
// 発・着・出発がそろったら、その時間帯の列車の経路を出す（「検索」は押さない）
let runJob = 0;
async function autoRun({ pins = true } = {}) {
  const j = ++runJob;
  const ok = $("from").value && $("to").value && $("band").value !== "";
  const trip = ok ? await bandTrip() : null;
  if (j !== runJob) return;
  if (trip) { if (trip !== S.trip) await run(trip); }
  else { clearResult(); if (pins) showPins(); }
}
// 左ペインの中身。代替経路のときは、条件・通常の経路・リスク地点をまとめて隠す
function show(id) {
  $("v-main").hidden = id === "v-plan";
  ["v-empty", "v-detail", "v-plan"].forEach((v) => $(v).hidden = v !== id);
}
// 代替経路から戻ったら、ペインを見ていた位置に戻す
let paneScroll = 0;
const narrow = () => window.innerWidth <= 900;
async function go(view, { fit = true } = {}) {
  const from = S.view;
  S.view = view;
  if (view === "plan") { S.res = S.plans[S.focus] || null; S.planSel = 0; }
  if (view === "plan" && from !== "plan") paneScroll = narrow() ? window.scrollY : $("pane").scrollTop;
  (view === "plan" ? renderPlan : renderDetail)();
  if (view !== from) {
    const y = view === "plan" ? (narrow() ? $("pane").offsetTop : 0) : paneScroll;
    if (narrow()) window.scrollTo(0, y); else $("pane").scrollTop = y;
  }
  drawMap(); legend(); drawSim();
  if (view === "plan") {
    if (!S.res) {
      const i = S.focus;
      if (!(await computePlans(i)) || S.view !== "plan" || S.focus !== i) return;
      S.res = S.plans[i]; renderPlan(); drawMap(); legend();
    }
    fitPlan();
  } else if (S.geo && fit) fitRoute();
}

async function run(trip) {
  stopPlay(); planJob++;
  Object.assign(S, { trip, geo: tripGeometry(trip), view: "detail", stops: [], prof: [], focus: null, plans: {}, res: null, planSel: 0, t: trip.o });
  setRainShift(trip);
  S.sections = hazardSections(S.geo);
  S.groups = groupSections(S.sections);
  await applyScen();
  if (S.trip !== trip) return;
  $("sim").hidden = false;
  go("detail");
}
// 雨のシナリオに合わせて、列車が通るころの雨と、リスク地点（止まる見込みの区間）を出し直す
async function applyScen() {
  const t = S.trip, scen = S.scen;
  scenIcon();
  const R = await loadScenario(scen);
  if (S.trip !== t || S.scen !== scen) return;
  S.R = R;
  judgeGroups(R, t, S.geo, S.groups);
  S.stops = S.groups.map((g, i) => i).filter((i) => S.groups[i].stop);
  if (!S.stops.includes(S.focus)) S.focus = null;
  S.prof = trainRainProfile(R, t, S.geo);
  renderSim();
}
function scenIcon() {
  const c = SCEN[S.scen];
  $("scen-ic").className = `ic ic-${c.ic} wx${S.scen + 1}`;
  $("scen-src").textContent = `${c.when}のアメダスの雨`;
  PaneWeather.mode(S.scen);  // 左ペインの背景の雨も、シナリオに合わせる
}

// 普段の運び方
// 遅れ・早まりの短い書き方（+6時間19分 / −1時間 / ±0）
function fmtDelayS(min) { return Math.abs(min) < 1 ? "±0" : (min < 0 ? "−" : "+") + fmtDur(Math.abs(min)); }
function delayBadge(min) { return `<span class="delay ${min > 0 ? "late" : "early"}">${fmtDelayS(min)}</span>`; }
// 駅ごとの時刻と、そのあいだの列車・トラック便（乗換案内の形）。幅に余裕があるので駅名は略さない
// カードの時刻の短い書き方: 当日は時刻だけ、翌日は「翌 13:02」、翌々日は「翌々 13:02」、その先は「3日後 13:02」
function fmtTS(min) {
  const d = Math.floor(Math.round(min) / 1440);
  return (d === 0 ? "" : d === 1 ? "翌 " : d === 2 ? "翌々 " : `${d}日後 `) + fmtHM(min);
}
function legRows(trip) {
  const L = trip.L, out = [];
  const st = (t, ic, name, sub) => out.push(`<li class="st"><span class="tm">${t != null ? fmtTS(t) : "—"}</span><span class="ic ic-${ic} c-rail"></span><span><b>${esc(name)}</b>${sub ? ` <span class="d">${sub}</span>` : ""}</span></li>`);
  const lg = (tr) => out.push(`<li class="lg"><span></span><span class="ic ic-${tr === "0" ? "truck c-truck" : "train-car-container c-rail"}"></span><span class="d">${tr === "0" ? "トラック便" : `${esc(tr)} 列車`}</span></li>`);
  st(trip.o, "warehouse", sName(L[0][0]), "発");
  L.forEach(([a, tr, , dep], i) => {
    if (i > 0) {
      const prev = L[i - 1][4], wait = dep != null && prev != null ? dep - prev : null;
      st(prev ?? dep, "transit-transfer", sName(a), wait != null && wait > 0 ? `乗継 ${fmtDur(wait)}` : "");
    }
    lg(tr);
  });
  st(trip.h, "flag-checkered", sName(L[L.length - 1][2]), "着");
  return `<ul class="steps">${out.join("")}</ul>`;
}

// 止まるかもしれない場所
// 区間の中のある位置の、手前と先の駅（[駅コード, 区間の中の km]）
function placePair(legIdx, km) {
  const leg = S.geo.legs[legIdx];
  const near = leg.shape.near.filter(([c]) => DATA.byCode[c].k === "station");
  let a = near[0], b = near[near.length - 1];
  for (const n of near) { if (n[1] <= km) a = n; if (n[1] > km) { b = n; break; } }
  return [a, b];
}
// 浸水・土砂の区間を、駅と駅のあいだごとにまとめる（aOff・bOff = 両端の駅の、発からの km）
function groupSections(secs) {
  const out = [];
  for (const s of secs) {
    const [pa, pb] = placePair(s.leg, (s.from + s.to) / 2), off = S.geo.legs[s.leg].off;
    const label = `${shortName(pa[0])}〜${shortName(pb[0])}`;
    const g = out.length && out[out.length - 1].label === label && out[out.length - 1].leg === s.leg ? out[out.length - 1] : null;
    const w = s.km3 + s.kd + s.km / 10;  // 止まる地点の印は、深い浸水か土砂の区間がいちばん長い所
    if (g) { g.km += s.km; g.km3 += s.km3; g.kd += s.kd; g.max = Math.max(g.max, s.max); g.to = off + s.to; g.runs.push([s.leg, s.from, s.to]); if (w > g.best) { g.best = w; g.cut = { leg: s.leg, km: (s.from + s.to) / 2 }; } }
    else out.push({ label, aOff: off + pa[1], bOff: off + pb[1], leg: s.leg, km: s.km, km3: s.km3, kd: s.kd, max: s.max, from: off + s.from, to: off + s.to, best: w, cut: { leg: s.leg, km: (s.from + s.to) / 2 }, runs: [[s.leg, s.from, s.to]] });
  }
  return out;
}
// 区間（両端の駅のあいだ）の線路の形。列車の区間ごとに 1 本
function grpLines(g) {
  const out = [];
  S.geo.legs.forEach((l) => {
    if (l.tr === "0") return;
    const a = Math.max(0, g.aOff - l.off), b = Math.min(l.shape.len, g.bOff - l.off);
    if (b > a) out.push(slice(l.shape.pts, l.shape.cum, a, b));
  });
  return out;
}
function grpPoint(g) { const l = S.geo.legs[g.cut.leg]; return pointAt(l.shape.pts, l.shape.cum, g.cut.km); }
// 1 時間の雨の札（気象庁の色）
// over: 区間の基準を超えた値（赤い枠で目立たせる）
function rainChip(mm, over = false) {
  const c = rainColor(mm);
  if (!c) return `<span class="chip rain dry">1h 雨なし</span>`;
  const dark = mm >= 20 && mm < 50;  // 黄・橙の地は黒い文字
  return `<span class="chip rain ${over ? "over" : ""}" style="background:rgb(${c.join(",")});color:${dark ? "#1f2933" : "#fff"}">1h ${Math.round(mm)}mm</span>`;
}
// 24 時間雨量の札
function accChip(mm, over = false) {
  const c = accColor(mm);
  if (!c) return `<span class="chip rain dry">24h ${Math.round(mm)}mm</span>`;
  const dark = mm >= 100 && mm < 200;
  return `<span class="chip rain ${over ? "over" : ""}" style="background:rgb(${c.join(",")});color:${dark ? "#1f2933" : "#fff"}">24h ${Math.round(mm)}mm</span>`;
}
// リスク地点のカードの右の表: 浸水3m以上・土砂崩れの長さと、雨。雨は 24 時間雨量を出す（基準を超えたら赤い枠）。
// 1 時間雨量だけが基準を超えて止まる見込みになった地点は、理由が見えるように 1 時間雨量を出す
function grpTable(g) {
  const km = (v, cls) => v >= 0.1 ? `<span class="chip ${cls}">${v.toFixed(1)}km</span>` : `<span class="none">—</span>`;
  const hourOnly = g.byHour && !g.byAcc;
  const rain = (hourOnly ? rainChip(g.rain, true) : accChip(g.acc, g.byAcc)).replace(/>(1h|24h) /, ">");
  return `<span class="kv">
      <span class="k">浸水3m以上</span>${km(g.km3, "fl3")}
      <span class="k">土砂崩れ</span>${km(g.kd, "fd")}
      <span class="k">${hourOnly ? "1h雨量" : "24h雨量"}</span>${rain}
    </span>`;
}
// 経路の詳細情報: 通常の経路と、浸水・土砂崩れリスク地点（止まる見込みの区間だけ）。地点を 1 つ選ぶと代替経路を見られる
function renderDetail() {
  show("v-detail");
  const t = S.trip, n = t.L.filter((l) => l[1] !== "0").length, k = S.stops.length;
  const rows = S.stops.map((i, r) => {
    const g = S.groups[i], sel = S.focus === i;
    return `<button type="button" class="sec ${sel ? "sel" : ""}" data-i="${i}" role="radio" aria-checked="${sel}">
        <span class="rank f3">${r + 1}</span>
        <span class="sec-b"><span class="ttl">${esc(g.label)}</span><span class="d">${scenDate(S.scen, g.tA).replace(/\(.\)/, "")} 通過</span></span>
        ${grpTable(g)}
        <span class="radio"></span>
      </button>`;
  }).join("");
  $("v-detail").innerHTML = `
    <h3 class="blk-h">通常の経路</h3>
    <div class="sum rail">
      <div class="meta"><span>${fmtDur(t.h - t.o)}</span><span>${Math.round(S.geo.len)}km</span><span>${n > 1 ? `乗継 ${n - 1} 回` : "直通"}</span></div>
      ${legRows(t)}
    </div>
    <h3 class="blk-h risk">浸水・土砂崩れリスク地点</h3>
    ${k ? `<div id="sec-list" role="radiogroup">${rows}</div>
      <button type="button" class="next stick" id="to-plan" ${S.focus == null ? "disabled" : ""}>代替経路を見る<span class="ic ic-chevron-right"></span></button>`
      : `<div class="okline"><span class="ic ic-train-car-container"></span>なし・普段どおり鉄道で</div>`}`;
  $("v-detail").querySelectorAll(".sec").forEach((b) => b.onclick = () => focusGroup(+b.dataset.i));
  if (k) $("to-plan").onclick = () => { stopPlay(); go("plan"); };
}
// リスク地点を 1 つ選ぶ: 地図をその区間に寄せ、つまみをその地点を通る時刻へ進め、「代替経路を見る」を押せるようにする
function focusGroup(i) {
  if (S.view !== "detail" || !S.stops.includes(i)) return;
  S.focus = i;
  $("v-detail").querySelectorAll(".sec").forEach((b) => { const on = +b.dataset.i === i; b.classList.toggle("sel", on); b.setAttribute("aria-checked", String(on)); });
  $("to-plan").disabled = false;
  const pts = grpLines(S.groups[i]).flat();
  drawMap();
  if (pts.length) fitPoints(pts);
  // つまみを、その地点を通る時刻（カードの「○○ 通過」）まで進める
  if (S.trip) {
    stopPlay();
    S.t = Math.min(Math.max(S.groups[i].tA, S.trip.o), S.trip.h);
    $("t").value = String(S.t);
    drawSim();
  }
}

// ------------------------------------------------------------------ 降雨シミュレーション
// 時刻のスライダー: 地図に、その時刻の雨と、予定の列車がいる所を出す。スライダーの帯は、列車が浴びる雨の色
function renderSim() {
  const t = S.trip;
  if (!t) return;
  const sl = $("t");
  sl.min = String(t.o); sl.max = String(t.h); sl.step = "10";
  S.t = Math.min(Math.max(S.t, t.o), t.h); sl.value = String(S.t);
  $("t-start").textContent = `${scenDate(S.scen, t.o)} 発`;
  $("t-end").textContent = `${scenDate(S.scen, t.h)} 着`;
  // 帯: 10 分ごとの、列車のいる所の雨（24 時間雨量を出しているときは 24 時間雨量、そうでなければ 1 時間雨量の色）
  const span = t.h - t.o || 1, stops = [], useAcc = $("ly-acc").checked || !$("ly-rain").checked;
  S.prof.forEach(([tt, mm, acc], k) => {
    const a = (tt - t.o) / span * 100, b = k + 1 < S.prof.length ? (S.prof[k + 1][0] - t.o) / span * 100 : 100;
    stops.push(`${(useAcc ? accCss(acc) : rainCss(mm)) || "#e3e8eb"} ${a.toFixed(2)}% ${b.toFixed(2)}%`);
  });
  $("trk-bg").style.background = `linear-gradient(90deg, ${stops.join(", ")})`;
  // 地図の経路線と同じく、帯の上（進む向きの左）に 3m 以上の浸水、下（右）に土砂の区間を通る時間を線で。
  // 地図を引いたときと同じくならす: 帯を 6px ごとのます目に切り、ます目の中でその想定を通る時間が 15% 以上なら線を引いてつなぐ。
  // リスク地点は、その区間を通る時間（入ってから出るまで）を赤く透けた箱で囲み、真ん中に地図と同じ番号の丸
  const pct = (tt) => (tt - t.o) / span * 100;
  const bars = (kind) => {
    const n = Math.max(60, Math.round(($("trk-bg").clientWidth || 600) / 6)), w = 100 / n, got = new Float32Array(n);
    S.geo.legs.forEach((l) => {
      if (l.tr === "0") return;
      const runs = kind === "f" ? l.shape.fl.filter((r) => r[2] === 3) : l.shape.ds || [];
      for (const [x, y] of runs) {
        const a = pct(timeOnLeg(l, x)), b = pct(timeOnLeg(l, y));
        for (let j = Math.max(0, Math.floor(a / w)); j <= Math.min(n - 1, Math.floor(b / w)); j++) got[j] += Math.max(0, Math.min(b, (j + 1) * w) - Math.max(a, j * w));
      }
    });
    let html = "", start = -1;
    for (let j = 0; j <= n; j++) {
      const on = j < n && got[j] >= 0.15 * w;
      if (on && start < 0) start = j;
      if (!on && start >= 0) { html += `<i class="${kind}" style="left:${(start * w).toFixed(2)}%;width:${((j - start) * w).toFixed(2)}%"></i>`; start = -1; }
    }
    return html;
  };
  const ranks = S.stops.map((i, r) => {
    const g = S.groups[i], a = pct(g.tA), b = Math.max(pct(g.tB), a + 0.8);
    return `<s class="rz" style="left:${a.toFixed(2)}%;width:${(b - a).toFixed(2)}%"></s><b class="rk" style="left:${((a + b) / 2).toFixed(2)}%" title="${esc(g.label)}">${r + 1}</b>`;
  }).join("");
  $("trk-marks").innerHTML = bars("f") + bars("d") + ranks;
  drawSim();
}
// 時刻 t に列車がいる所・浴びている雨・止まる見込みの区間の中か
function trainState(t) {
  const p = trainAt(S.trip, S.geo, t), leg = S.geo.legs[p.leg], off = leg.off + p.km;
  const mm = S.R ? rainAt(S.R, p.pt[0], p.pt[1], t) : 0, acc = S.R ? accAt(S.R, p.pt[0], p.pt[1], t) : 0;
  const stop = S.stops.some((i) => off >= S.groups[i].aOff - 0.3 && off <= S.groups[i].bOff + 0.3);
  const where = leg.tr === "0" ? "トラック便" : (() => { const [a, b] = placePair(p.leg, p.km); return a[0] === b[0] ? shortName(a[0]) : `${shortName(a[0])}〜${shortName(b[0])}`; })();
  return { pt: p.pt, mm, acc, stop, where, state: stop ? "stop" : mm >= 1 ? "wet" : "dry" };
}
function drawSim() {
  if (!map || !map.getSource("train")) return;
  if (!S.trip || !S.R) {
    map.getSource("train").setData(fc([]));
    for (const id of ["rain", "acc"]) if (map.getLayer(id)) map.setLayoutProperty(id, "visibility", "none");
    return;
  }
  const st = trainState(S.t);
  // 代替経路を見ているあいだは、予定の列車は出さない
  map.getSource("train").setData(fc(S.view === "detail" ? [point(st.pt, { icon: `train-${st.state}` })] : []));
  // 地図の雨: 24 時間雨量（acc）と 1 時間雨量（rain）。出していない層は描かない
  for (const [id, kind, box] of [["acc", "acc", "ly-acc"], ["rain", "hour", "ly-rain"]]) {
    const on = $(box).checked;
    if (on) {
      const changed = drawRainFrame(S.R, S.scen, S.t, kind), src = map.getSource(id);
      if (!src) {
        map.addSource(id, { type: "canvas", canvas: RAIN_KIND[kind].canvas, coordinates: rainCoords(S.R), animate: false });
        map.addLayer({ id, type: "raster", source: id, paint: { "raster-opacity": id === "acc" ? 0.45 : 0.72, "raster-resampling": "linear", "raster-fade-duration": 0 } }, "net");
      } else if (changed) {
        // canvas を描き直したら、1 枚ぶんだけ地図に送る
        src.play(); map.once("render", () => src.pause());
      }
    }
    if (map.getLayer(id)) map.setLayoutProperty(id, "visibility", on ? "visible" : "none");
  }
}
let playTimer = null;
function stopPlay() { if (playTimer) { clearInterval(playTimer); playTimer = null; } $("play").innerHTML = `<span class="ic ic-play"></span>`; }
function togglePlay() {
  if (playTimer) return stopPlay();
  if (!S.trip) return;
  if (S.t >= S.trip.h) S.t = S.trip.o;
  $("play").innerHTML = `<span class="ic ic-pause"></span>`;
  playTimer = setInterval(() => {
    S.t = Math.min(S.trip.h, S.t + 10); $("t").value = String(S.t); drawSim();
    if (S.t >= S.trip.h) stopPlay();
  }, 90);
}

// 選んだリスク地点 1 つを避ける運び方
let planJob = 0;
const addKm = (list) => list.reduce((o, km) => { for (const [k, v] of Object.entries(km)) o[k] = (o[k] || 0) + v; return o; }, {});
async function computePlans(i) {
  const job = ++planJob, t = S.trip, g = S.groups[i];
  const res = await buildPlans(t, S.geo, [{ aOff: g.aOff, bOff: g.bOff, pt: grpPoint(g) }]);
  if (job !== planJob || S.trip !== t) return false;
  S.plans[i] = res;
  // 代わりのトラックの道の浸水想定・土砂災害警戒区域（地図画像を読むので後から出す）
  res.plans.forEach((p) => Promise.all(p.trucks.map((h) => Promise.all([floodOnLine(h.road.pts), doshaOnLine(h.road.pts)])))
    .then((rs) => { p.flood = addKm(rs.map((r) => r[0].km)); p.dosha = addKm(rs.map((r) => r[1].km)); if (S.view === "plan" && S.res === res) renderPlan(); }));
  return true;
}
const PLAN_TXT = {
  A: { tag: "区間だけトラック", ic: "swap-horizontal" },
  B: { tag: "届け先までトラック", ic: "truck" },
  C: { tag: "最初からトラック", ic: "truck-fast" },
};
// 駅 ―トラック― 駅 ―列車― 駅 … の並び（予定の列車で手前の駅まで行く所は省く）
function planRoute(p) {
  const pt = (c) => `<span class="pt">${esc(shortName(c))}</span>`;
  const seg = (ic, cls, txt) => `<span class="seg ${cls}"><span class="ic ic-${ic}"></span>${txt}</span>`;
  const hs = p.hops.filter((h) => !h.orig);
  return pt(hs[0].from) + hs.map((h) => (h.type === "truck"
    ? seg("truck", "t", `${Math.round(h.road.km)}km・${fmtDur(h.drive.drive)}`)
    : seg("train-car-container", "r", `${fmtHM(h.dep)} 発`)) + pt(h.to)).join("");
}
function planChips(p) {
  const c = [];
  const pc = Math.round(p.prio * 100);
  c.push(`<span class="chip ${pc >= 95 ? "ok" : "none"}" title="緊急輸送道路・重要物流道路を通る割合">緊急輸送道路 ${pc}%</span>`);
  const swaps = p.hops.length - 1 + (p.hops[0].type === "truck" && p.kind !== "C" ? 1 : 0);
  if (swaps > 0) c.push(`<span class="chip none" title="列車とトラックのあいだの積み替え（1 回 ${ASSUME.transship} 分）">積み替え ${swaps} 回</span>`);
  const rests = p.trucks.reduce((x, h) => x + h.drive.rests, 0);
  if (rests) c.push(`<span class="chip none">休息 ${rests} 回</span>`);
  p.trucks.flatMap((h) => h.road.ferries).forEach(([nm]) => c.push(`<span class="chip none">${esc(nm)} フェリー</span>`));
  if (!p.flood) c.push(`<span class="chip none">浸水・土砂を確認中…</span>`);
  else {
    const k3 = p.flood[3] || 0, kf = k3 + (p.flood[2] || 0), kd = (p.dosha[1] || 0) + (p.dosha[2] || 0);
    if (kf >= 0.1) c.push(`<span class="chip ${k3 >= 0.1 ? "fl3" : "f2"}" title="0.5m 以上の浸水想定（うち 3m 以上 ${k3.toFixed(1)}km）">浸水 ${kf.toFixed(1)}km</span>`);
    if (kd >= 0.1) c.push(`<span class="chip fd" title="土砂災害警戒区域">土砂 ${kd.toFixed(1)}km</span>`);
    if (kf < 0.1 && kd < 0.1) c.push(`<span class="chip ok">浸水・土砂なし</span>`);
  }
  return c.join("");
}
function renderPlan() {
  show("v-plan");
  const g = S.groups[S.focus];
  const head = `<div class="plan-top"><button type="button" class="back" id="back"><span class="ic ic-arrow-left"></span>戻る</button><h2 class="pane-h">代替経路</h2></div>
    <div class="cut"><span class="ic ic-alert-outline"></span><b>${esc(g.label)}</b><span class="d">を避けると</span></div>
    <div class="base"><span class="ic ic-train-car-container"></span>普段<b>${fmtT(S.trip.h)}</b>着</div>`;
  const back = () => { $("back").onclick = () => go("detail"); };
  if (!S.res) { $("v-plan").innerHTML = `${head}<p class="empty">計算しています…</p>`; back(); return; }
  const plans = S.res.plans;
  $("v-plan").innerHTML = `${head}
    ${plans.map((p, i) => `
      <button class="plan ${S.planSel === i ? "sel" : ""}" data-i="${i}">
        <span class="plan-h"><span class="ic ic-${PLAN_TXT[p.kind].ic}"></span>${PLAN_TXT[p.kind].tag}</span>
        <span class="sum-t">${fmtT(p.hand)}<small>着</small>${delayBadge(p.delay)}</span>
        <span class="route">${planRoute(p)}</span>
        <span class="chips">${planChips(p)}</span>
      </button>`).join("")}`;
  $("v-plan").querySelectorAll(".plan").forEach((b) => b.onclick = () => { S.planSel = +b.dataset.i; renderPlan(); drawMap(); legend(); fitPlan(); });
  back();
}

// ------------------------------------------------------------------ 地図
let map;
async function svgImg(name, color, px) {
  const svg = (await (await fetch(`icons/${name}.svg`)).text()).replace(/currentColor/g, color).replace(/width="1em" height="1em"/, `width="${px}" height="${px}"`);
  const img = new Image(); img.src = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(svg); await img.decode();
  return img;
}
// S・G のピン（Google マップのような雫の形に文字）。形は Material Design Icons の map-marker の外側の線
const PIN = { s: ["S", "#1e8e3e", "#146c2e"], g: ["G", "#ea4335", "#b31412"] };
async function letterPin(letter, fill, stroke) {
  const d = (await (await fetch("icons/map-marker.svg")).text()).match(/ d="([^"]+)"/)[1];
  const shape = new Path2D(d.slice(d.indexOf("M12 2")));  // 中の丸い穴を除く
  const r = 2, sc = 2.2, w = 36, h = 50, ox = w / 2 - 12 * sc, oy = h - 2 - 22 * sc;
  const c = document.createElement("canvas"); c.width = w * r; c.height = h * r;
  const x = c.getContext("2d");
  x.setTransform(r * sc, 0, 0, r * sc, r * ox, r * oy);
  x.shadowColor = "rgba(0,0,0,.35)"; x.shadowBlur = 3 * r; x.shadowOffsetY = r;
  x.fillStyle = fill; x.fill(shape);
  x.shadowColor = "transparent"; x.lineWidth = 1.2 / sc; x.strokeStyle = stroke; x.stroke(shape);
  x.setTransform(r, 0, 0, r, 0, 0);
  x.fillStyle = "#fff"; x.font = `700 17px system-ui, "Noto Sans JP", sans-serif`; x.textAlign = "center"; x.textBaseline = "middle";
  x.fillText(letter, w / 2, oy + 9 * sc + 1);
  return x.getImageData(0, 0, c.width, c.height);
}
async function badge(name, fg, bg, size = 34) {
  const img = await svgImg(name, fg, size * 0.6);
  const c = document.createElement("canvas"); c.width = c.height = size;
  const x = c.getContext("2d");
  x.beginPath(); x.arc(size / 2, size / 2, size / 2 - 2, 0, Math.PI * 2); x.fillStyle = bg; x.fill();
  x.lineWidth = 2.5; x.strokeStyle = "#fff"; x.stroke();
  x.drawImage(img, size * 0.2, size * 0.2, size * 0.6, size * 0.6);
  return x.getImageData(0, 0, size, size);
}
const KEEP = new Set(["background", "park", "water", "waterway", "landcover_wood", "landuse_residential",
  "highway_minor", "highway_major_casing", "highway_major_inner", "highway_major_subtle",
  "highway_motorway_casing", "highway_motorway_inner", "highway_motorway_subtle", "railway",
  "boundary_state", "boundary_country_z5-", "label_city", "label_town", "label_state", "label_city_capital"]);
async function baseStyle() {
  const st = await (await fetch("https://tiles.openfreemap.org/styles/positron")).json();
  st.layers = st.layers.filter((l) => KEEP.has(l.id)).map((l) => {
    if (l.type === "symbol") {
      l.layout = Object.assign({}, l.layout, { "text-field": ["coalesce", ["get", "name:ja"], ["get", "name"]] });
      l.paint = Object.assign({}, l.paint, { "text-color": "#7a848d", "text-halo-color": "#fff", "text-halo-width": 1.5 });
    }
    if (l.id === "railway") l.paint = Object.assign({}, l.paint, { "line-color": "#d0d4d8", "line-width": 1 });
    return l;
  });
  return st;
}
const fc = (features) => ({ type: "FeatureCollection", features });
const line = (coords, props = {}) => ({ type: "Feature", geometry: { type: "LineString", coordinates: coords }, properties: props });
const point = (c, props = {}) => ({ type: "Feature", geometry: { type: "Point", coordinates: c }, properties: props });

async function initMap() {
  // 広い画面では、はじめに日本全体をペインの右の地図に収める
  const view = window.innerWidth > 900 ? { bounds: [[129, 31], [145.8, 45.5]], fitBoundsOptions: { padding: fitPad(30, 10) } } : { center: [137.5, 36.2], zoom: 4.6 };
  map = new maplibregl.Map({ container: "map", style: await baseStyle(), ...view, attributionControl: false, minZoom: 3.5 });
  map.addControl(new maplibregl.NavigationControl({ showCompass: false }), "top-right");
  map.addControl(new maplibregl.AttributionControl({ compact: true, customAttribution:
    `<a href="https://ckan.odpt.org/dataset/jrfreight_chonly_container" target="_blank" rel="noopener">ODPT（JR貨物 コンテナ時刻表）</a>・<a href="https://disaportal.gsi.go.jp/" target="_blank" rel="noopener">ハザードマップポータル</a>・<a href="https://www.data.jma.go.jp/risk/obsdl/" target="_blank" rel="noopener">気象庁（アメダス）</a>・<a href="about.html">出典</a>` }), "bottom-right");
  await new Promise((r) => map.on("load", r));
  // 出典は「i」に畳んでおく（開いたままだと凡例に重なる）
  document.querySelectorAll(".maplibregl-ctrl-attrib").forEach((e) => e.classList.remove("maplibregl-compact-show"));
  for (const [k, [l, f, st]] of Object.entries(PIN)) map.addImage(`pin-${k}`, await letterPin(l, f, st), { pixelRatio: 2 });
  map.addImage("cut", await badge("alert-outline", "#fff", "#d62828", 36));
  map.addImage("swap", await badge("swap-horizontal", "#fff", "#e8590c", 30));
  for (const [k, col] of Object.entries(TRAIN_COL)) map.addImage(`train-${k}`, await badge("train-car-container", "#fff", col, 38));

  map.addSource("flood-tiles", { type: "raster", tiles: [FLOOD_TILE], tileSize: 256, maxzoom: 17, attribution: "洪水浸水想定区域: ハザードマップポータルサイト" });
  map.addLayer({ id: "flood-tiles", type: "raster", source: "flood-tiles", paint: { "raster-opacity": 0.6 }, layout: { visibility: $("ly-flood").checked ? "visible" : "none" } });
  DOSHA_TILES.forEach((url, i) => {
    // 出典は 1 つ目にだけ付ける（attribution に undefined を渡すと MapLibre が受け付けず、層ごと出ない）
    map.addSource(`dosha-${i}`, Object.assign({ type: "raster", tiles: [url], tileSize: 256, maxzoom: 15 }, i ? {} : { attribution: "土砂災害警戒区域: ハザードマップポータルサイト" }));
    // 引いたときの画像は区域が塊になって浸水の色と紛らわしいので、寄せたときだけ出す
    map.addLayer({ id: `dosha-${i}`, type: "raster", source: `dosha-${i}`, minzoom: 8, paint: { "raster-opacity": 0.7 }, layout: { visibility: $("ly-dosha").checked ? "visible" : "none" } });
  });

  // 全国の線路
  const net = [];
  for (const [k, s] of Object.entries(DATA.segs)) if (!s.truck && !s.rough) net.push(line(decodePolyline(s.p)));
  map.addSource("net", { type: "geojson", data: fc(net) });
  map.addLayer({ id: "net", type: "line", source: "net", paint: { "line-color": "#8aa4ab", "line-width": ["interpolate", ["linear"], ["zoom"], 4, 0.8, 9, 2], "line-opacity": 0.7 } });

  for (const id of ["zones", "route", "route-flood", "plan-rail", "plan-truck", "marks", "ranks"]) map.addSource(id, { type: "geojson", data: fc([]) });
  // リスク地点の区間（入ってから出るまで）を、経路の下に赤く透けた太い帯で（選んでいる地点は少し濃く）
  map.addLayer({ id: "zones", type: "line", source: "zones", layout: { "line-cap": "round", "line-join": "round" },
    paint: { "line-color": RISK_COL, "line-width": 26, "line-opacity": ["case", ["==", ["get", "sel"], 1], 0.45, 0.28] } });
  // 経路の両脇に、3m 以上の浸水（進む向きの左・赤）と土砂（右・茶）の区間を別々の線で（白いふちつき）
  const side = ["match", ["get", "k"], "f", -HAZ_OFF, HAZ_OFF];
  map.addLayer({ id: "haz-case", type: "line", source: "route-flood", layout: { "line-cap": "butt", "line-join": "round" },
    paint: { "line-color": "#fff", "line-width": 6.5, "line-offset": side } });
  map.addLayer({ id: "haz", type: "line", source: "route-flood", layout: { "line-cap": "butt", "line-join": "round" },
    paint: { "line-color": ["match", ["get", "k"], "f", FL3_COL, FCOL[4]], "line-width": 4, "line-offset": side } });
  map.addLayer({ id: "route-case", type: "line", source: "route", layout: { "line-cap": "round", "line-join": "round" }, paint: { "line-color": "#fff", "line-width": 8 } });
  map.addLayer({ id: "route", type: "line", source: "route", layout: { "line-cap": "round", "line-join": "round" },
    paint: { "line-color": ["case", ["==", ["get", "truck"], 1], "#e8590c", "#0b7285"], "line-width": 4.5, "line-opacity": ["case", ["==", ["get", "dim"], 1], 0.35, 1] } });
  // 進む向きに流れる白い点（animateFlow で動かす）。区間で切らない経路の線に描くので、点の並びは途切れない
  map.addLayer({ id: "route-flow", type: "line", source: "route", filter: ["!=", ["get", "dim"], 1], layout: { "line-cap": "butt", "line-join": "round" },
    paint: { "line-color": "#fff", "line-width": FLOW.rail.w, "line-opacity": 0.95, "line-dasharray": dashAt(FLOW.rail, 0), "line-dasharray-transition": { duration: 0, delay: 0 } } });
  // 地図を引いたり寄せたりして、浸水・土砂の区間をならす細かさが変わったら描き直す
  map.on("zoomend", () => { if (S.geo && S.view === "detail" && smoothBand() !== S.floodBand) drawMap(); });
  map.addLayer({ id: "plan-rail", type: "line", source: "plan-rail", layout: { "line-cap": "round" }, paint: { "line-color": "#0b7285", "line-width": 4.5 } });
  map.addLayer({ id: "plan-rail-flow", type: "line", source: "plan-rail", layout: { "line-cap": "butt", "line-join": "round" },
    paint: { "line-color": "#fff", "line-width": FLOW.rail.w, "line-opacity": 0.95, "line-dasharray": dashAt(FLOW.rail, 0), "line-dasharray-transition": { duration: 0, delay: 0 } } });
  map.addLayer({ id: "plan-truck-case", type: "line", source: "plan-truck", layout: { "line-cap": "round" }, paint: { "line-color": "#fff", "line-width": 7 } });
  map.addLayer({ id: "plan-truck", type: "line", source: "plan-truck", layout: { "line-cap": "round" },
    paint: { "line-color": ["case", ["==", ["get", "none"], 1], NONE_COL, "#e8590c"], "line-width": FLOW.truck.w, "line-dasharray": dashAt(FLOW.truck, 0), "line-dasharray-transition": { duration: 0, delay: 0 } } });

  map.addSource("stations", { type: "geojson", data: fc(DATA.stations.map((s) => point([s.lon, s.lat], { n: shortName(s.c), k: s.k, c: s.c }))) });
  map.addLayer({ id: "stations", type: "circle", source: "stations",
    paint: { "circle-radius": ["interpolate", ["linear"], ["zoom"], 4, 2, 9, 5], "circle-color": ["case", ["==", ["get", "k"], "station"], "#0b7285", "#fff"], "circle-stroke-color": "#0b7285", "circle-stroke-width": 1.2 } });
  map.addLayer({ id: "stations-label", type: "symbol", source: "stations", minzoom: 7,
    layout: { "text-field": ["get", "n"], "text-font": FONT, "text-size": 11, "text-offset": [0, 1.1], "text-anchor": "top" }, paint: { "text-color": "#095c6b", "text-halo-color": "#fff", "text-halo-width": 1.5 } });

  map.addLayer({ id: "marks", type: "symbol", source: "marks",
    layout: { "icon-image": ["get", "icon"], "icon-anchor": ["case", ["in", "pin", ["get", "icon"]], "bottom", "center"], "icon-allow-overlap": true, "text-field": ["get", "label"], "text-font": FONT, "text-size": 12, "text-offset": [0, 0.9], "text-anchor": "top", "text-optional": true },
    paint: { "text-color": "#1f2933", "text-halo-color": "#fff", "text-halo-width": 2 } });

  // リスク地点の番号（押すと選ぶ）
  map.addLayer({ id: "ranks", type: "circle", source: "ranks",
    paint: { "circle-radius": 11, "circle-color": RISK_COL, "circle-stroke-color": ["case", ["==", ["get", "sel"], 1], "#1f2933", "#fff"], "circle-stroke-width": ["case", ["==", ["get", "sel"], 1], 3, 2] } });
  map.addLayer({ id: "ranks-label", type: "symbol", source: "ranks",
    layout: { "text-field": ["to-string", ["get", "r"]], "text-font": ["Noto Sans Bold"], "text-size": 13, "text-allow-overlap": true },
    paint: { "text-color": "#fff" } });
  map.on("click", "ranks", (e) => { if (S.view === "detail" && e.features.length) { e.preventDefault(); focusGroup(e.features[0].properties.i); } });

  // 降雨シミュレーションの列車（雨なし・雨の中・止まる見込みの区間で色を変える）
  map.addSource("train", { type: "geojson", data: fc([]) });
  map.addLayer({ id: "train", type: "symbol", source: "train", layout: { "icon-image": ["get", "icon"], "icon-allow-overlap": true, "icon-ignore-placement": true } });

  // 駅を押して、発・着の駅に選ぶ（区間の番号の丸を押したときは、その区間に寄せるほうを先にする）
  map.on("click", (e) => {
    if (e.defaultPrevented) return;
    const cs = stationsAt(e.point);
    if (cs.length) stationPopup(cs[0], cs.slice(1, 6));
  });
  map.on("mousemove", (e) => {
    map.getCanvas().style.cursor = stationsAt(e.point).length || map.queryRenderedFeatures(e.point, { layers: ["ranks"] }).length ? "pointer" : "";
  });

  animateFlow();
  layerToggles();
}

// 経路の向き: 線の上の破線を、進む向き（線の始めから終わりへ）に少しずつずらして流す。
// 列車は青い線の上に白い点、代わりのトラックは破線そのものを流す。長さは線の幅が単位（d: 線、g: すきま、w: 線の幅 px）
const FLOW = { rail: { d: 2, g: 7, w: 2 }, truck: { d: 2, g: 1.25, w: 4 } };
const FLOW_PX_S = 30;  // 流れる速さ（画面の px／秒）
// 破線を o（線の幅が単位）だけ先へずらした line-dasharray
function dashAt({ d, g }, o) {
  const P = d + g;
  o = ((o % P) + P) % P;
  return o + d <= P ? [0, o, d, P - o - d] : [o + d - P, P - d, P - o, 0];
}
function animateFlow() {
  const layers = [["route-flow", FLOW.rail, () => !!S.geo], ["plan-rail-flow", FLOW.rail, () => S.view === "plan" && !!S.res], ["plan-truck", FLOW.truck, () => S.view === "plan" && !!S.res]];
  let last = -1;
  const tick = (now) => {
    // 1px 動くごとに描き直す（ずらし方は 1 周ぶんしかないので、地図の破線の画像も増えない）
    const px = Math.floor(now / 1000 * FLOW_PX_S);
    if (px !== last) {
      last = px;
      for (const [id, f, on] of layers) {
        if (!on() || !map.getLayer(id)) continue;
        const P = Math.round((f.d + f.g) * f.w);
        map.setPaintProperty(id, "line-dasharray", dashAt(f, (px % P) / f.w));
      }
    }
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}

// 「表示」の項目の横に、面の色の見本
function layerSwatches() {
  const sw = (list) => list.map(([c, t]) => `<i style="background:#${c}" title="${t}"></i>`).join("");
  $("sw-flood").innerHTML = sw(FLOOD_SW);
  $("sw-road").innerHTML = `<i title="緊急輸送道路"></i>`;
  $("sw-dosha").innerHTML = sw(DOSHA_SW);
  $("sw-rain").innerHTML = RAIN_COLORS.slice().reverse().map(([v, c]) => `<i style="background:rgb(${c.join(",")})" title="1時間 ${v}mm 以上"></i>`).join("");
  $("sw-acc").innerHTML = ACC_COLORS.slice().reverse().map(([v, c]) => `<i style="background:rgb(${c.join(",")})" title="24時間 ${v}mm 以上"></i>`).join("");
}
function layerToggles() {
  layerSwatches();
  const vis = (id, on) => map.getLayer(id) && map.setLayoutProperty(id, "visibility", on ? "visible" : "none");
  $("ly-net").onchange = (e) => vis("net", e.target.checked);
  $("ly-road").onchange = (e) => { if (e.target.checked) showRoads(); else vis("eroads", false); };
  $("ly-sta").onchange = (e) => { vis("stations", e.target.checked); vis("stations-label", e.target.checked); };
  $("ly-flood").onchange = (e) => { vis("flood-tiles", e.target.checked); legend(); };
  $("ly-dosha").onchange = (e) => { DOSHA_TILES.forEach((_, i) => vis(`dosha-${i}`, e.target.checked)); legend(); };
  // 雨の層を切り替えたら、描き直して、つまみの帯の色も合わせる
  $("ly-rain").onchange = $("ly-acc").onchange = () => { renderSim(); drawSim(); legend(); };
  $("layers-ttl").onclick = () => $("layers").classList.toggle("open");
}

// 緊急輸送道路の層（はじめは出さない。はじめて ON にしたときに読み込む）。第 1 次を太く、2 次・3 次を細く。
// 色は、代替経路の札「緊急輸送道路 ○%」と同じ緑
let roadsLoading = null;
async function showRoads() {
  if (map.getLayer("eroads")) { map.setLayoutProperty("eroads", "visibility", "visible"); return; }
  roadsLoading = roadsLoading || loadJSON("data/eroads.json");
  const d = await roadsLoading, fs = [];
  for (const [k, list] of Object.entries(d)) for (const s of list) fs.push(line(decodePolyline(s), { k: +k }));
  if (map.getLayer("eroads")) return;
  map.addSource("eroads", { type: "geojson", data: fc(fs) });
  const w = (a, b, c) => ["match", ["get", "k"], 1, a, 2, b, c];
  map.addLayer({ id: "eroads", type: "line", source: "eroads", layout: { "line-join": "round", "line-cap": "round", visibility: $("ly-road").checked ? "visible" : "none" },
    paint: { "line-color": "#2b8a3e", "line-opacity": ["interpolate", ["linear"], ["zoom"], 4, 0.5, 9, 0.8],
      "line-width": ["interpolate", ["linear"], ["zoom"], 4, w(0.9, 0.45, 0.3), 10, w(3, 2, 1.4)] } }, "net");
}

// 押した所から 14px 以内の駅を近い順に（S・G のピンを押したときはその駅を先に）
function stationsAt(pt) {
  const out = [];
  const pinHit = map.queryRenderedFeatures(pt, { layers: ["marks"] }).find((f) => f.properties.c);
  if (pinHit) out.push(pinHit.properties.c);
  if (!map.getLayer("stations") || map.getLayoutProperty("stations", "visibility") === "none") return out;
  const r = 14, fs = map.queryRenderedFeatures([[pt.x - r, pt.y - r], [pt.x + r, pt.y + r]], { layers: ["stations"] });
  const near = fs.map((f) => { const q = map.project(f.geometry.coordinates); return [Math.hypot(q.x - pt.x, q.y - pt.y), f.properties.c]; })
    .filter(([dd]) => dd <= r).sort((a, b) => a[0] - b[0]);
  for (const [, c] of near) if (!out.includes(c)) out.push(c);
  return out;
}
// ポップアップは、地図の端で切れないように内側へ向けて開く
function popupAnchor(ll) {
  const q = map.project(ll), W = map.getContainer().clientWidth, H = map.getContainer().clientHeight;
  const v = q.y < H / 2 ? "top" : "bottom", hz = q.x < 140 ? "left" : q.x > W - 140 ? "right" : "";
  return hz ? `${v}-${hz}` : v;
}
let popup = null;
async function stationPopup(c, others = []) {
  const s = DATA.byCode[c], f = $("from").value, t = $("to").value;
  let fromWhy = "", toWhy = "";
  if (!s.cargo) fromWhy = toWhy = "コンテナを扱っていない駅です";
  if (f === c) fromWhy = "発の駅に選んでいます";
  else if (!fromWhy && !Object.keys(await routesFrom(c)).length) fromWhy = "ここから出すコンテナ列車はありません";
  if (!toWhy) {
    if (t === c) toWhy = "着の駅に選んでいます";
    else if (!f) toWhy = "先に発の駅を選んでください";
    else if (f === c) toWhy = "発の駅と同じです";
    else if (!(await routesFrom(f))[c]) toWhy = `${shortName(f)}からこの駅へ運ぶコンテナ列車はありません`;
  }
  const btn = (a, k, label, why) => `<button type="button" data-a="${a}" ${why ? "disabled" : ""}><span class="sg ${k}">${k.toUpperCase()}</span><span>${label}${why ? `<span class="why">${esc(why)}</span>` : ""}</span></button>`;
  if (popup) popup.remove();
  const ll = [s.lon, s.lat];
  popup = new maplibregl.Popup({ className: "st-pop", maxWidth: "250px", offset: 12, anchor: popupAnchor(ll) })
    .setLngLat(ll)
    .setHTML(`<div class="nm">${esc(sName(c))}</div>${s.k !== "station" ? `<div class="kd">トラック便で駅とつなぐ拠点</div>` : ""}
      <div class="acts">${btn("from", "s", "発の駅にする", fromWhy)}${btn("to", "g", "着の駅にする", toWhy)}</div>
      ${others.length ? `<div class="near">近くの駅: ${others.map((o) => `<button type="button" data-c="${o}">${esc(shortName(o))}</button>`).join("")}</div>` : ""}`)
    .addTo(map);
  const el = popup.getElement();
  el.querySelector('[data-a="from"]').onclick = () => { popup.remove(); setFrom(c); };
  el.querySelector('[data-a="to"]').onclick = () => { popup.remove(); setTo(c); };
  el.querySelectorAll("[data-c]").forEach((b) => b.onclick = () => stationPopup(b.dataset.c, [c, ...others].filter((o) => o !== b.dataset.c)));
}

function fitPlan() {
  if (!S.res || !S.res.plans.length) return;
  const p = S.res.plans[S.planSel];
  fitPoints(p.trucks.flatMap((h) => h.road.pts).concat(S.res.stops.map((s) => s.pt)));
}
// 広い画面では地図の下に時刻のつまみが重なるので、地図の見える所はその上だけ（ペインは地図の左に並ぶ）
function fitPad(wideV, narrowV) {
  if (narrow()) return { top: narrowV, bottom: narrowV, left: narrowV, right: narrowV };
  const sb = $("sim");
  return { top: wideV, bottom: wideV + (sb.hidden ? 0 : sb.offsetHeight + 12), left: wideV, right: wideV };
}
function fitPoints(pts) {
  if (!map) return;
  const b = pts.reduce((bb, p) => bb.extend(p), new maplibregl.LngLatBounds(pts[0], pts[0]));
  // PC では左上の「表示」と凡例の列に区間の入口（列車がいる所）が隠れないよう、その幅のぶん空ける
  const pad = fitPad(70, 60);
  if (!narrow()) pad.left = Math.max(pad.left, document.querySelector(".maptl").offsetWidth + 36);
  map.fitBounds(b, { padding: pad, duration: 600, maxZoom: 10 });
}
function fitRoute(extra = []) {
  if (!map) return;
  const pts = S.geo.legs.flatMap((l) => l.shape.pts).concat(extra);
  const b = pts.reduce((bb, p) => bb.extend(p), new maplibregl.LngLatBounds(pts[0], pts[0]));
  map.fitBounds(b, { padding: fitPad(50, 35), duration: 600, maxZoom: 11 });
}

function drawMap() {
  if (!map || !map.getSource("route")) return;
  const R = [], F = [], M = [], PR = [], PT = [], RK = [], Z = [];
  // S・G のピンは、左で選んでいる発・着の駅
  for (const [k, c] of [["s", $("from").value], ["g", $("to").value]]) {
    if (c) M.push(point([DATA.byCode[c].lon, DATA.byCode[c].lat], { icon: `pin-${k}`, label: shortName(c), c }));
  }
  if (S.geo) drawResult(R, F, M, PR, PT, RK, Z);
  map.getSource("zones").setData(fc(Z));
  map.getSource("route").setData(fc(R));
  map.getSource("route-flood").setData(fc(F));
  map.getSource("plan-rail").setData(fc(PR));
  map.getSource("plan-truck").setData(fc(PT));
  map.getSource("marks").setData(fc(M));
  map.getSource("ranks").setData(fc(RK.reverse()));
}
// 線路の上の 3m 以上の浸水（k: "f"）と土砂（k: "d"）の区間を、それぞれ 1 本の線に（0.5〜3m の浸水は描かない）。
// 地図を引いているときは、細かい切れ目をならして線を続ける: 経路を、引くほど長います目（ズーム 10 で 0.5km＝画面で 8px ほど、
// 1 段引くごとに 2 倍）に切り、ます目の中でその想定のある長さが 15% 以上なら線を引き、続くます目をつなぐ。ズーム 11 からは元のまま
const SMOOTH_RAW = 11;
const HAZ_OFF = 6;  // 経路の中心から両脇の線までの距離（px）
function smoothBand() { return map ? Math.max(4, Math.min(SMOOTH_RAW, Math.floor(map.getZoom()))) : SMOOTH_RAW; }
function floodLines(band) {
  const out = [];
  S.geo.legs.forEach((l) => {
    if (l.tr === "0") return;
    const kinds = { f: l.shape.fl.filter((r) => r[2] === 3), d: l.shape.ds || [] };
    for (const [k, runs] of Object.entries(kinds)) {
      const piece = (a, b) => { if (b - a > 0.01) out.push(line(slice(l.shape.pts, l.shape.cum, a, b), { k })); };
      if (band >= SMOOTH_RAW) { runs.forEach(([x, y]) => piece(x, y)); continue; }
      const w = 0.5 * 2 ** (10 - band), len = l.shape.len, n = Math.max(1, Math.ceil(len / w)), got = new Float32Array(n);
      for (const [x, y] of runs) {
        for (let j = Math.floor(x / w); j <= Math.min(n - 1, Math.floor(y / w)); j++) {
          const o = Math.min(y, (j + 1) * w) - Math.max(x, j * w);
          if (o > 0) got[j] += o;
        }
      }
      let start = -1;
      for (let j = 0; j <= n; j++) {
        const on = j < n && got[j] >= 0.15 * (Math.min(len, (j + 1) * w) - j * w);
        if (on && start < 0) start = j;
        if (!on && start >= 0) { piece(start * w, Math.min(len, j * w)); start = -1; }
      }
    }
  });
  return out;
}
function drawResult(R, F, M, PR, PT, RK, Z) {
  const planMode = S.view === "plan" && S.res;
  S.geo.legs.forEach((l) => R.push(line(l.shape.pts, { truck: l.tr === "0" ? 1 : 0, dim: planMode ? 1 : 0 })));
  // リスク区間の帯: 経路の詳細ではリスク地点すべて、代替経路では避ける地点だけ
  const zones = S.view === "detail" ? S.stops : S.focus != null ? [S.focus] : [];
  zones.forEach((i) => grpLines(S.groups[i]).forEach((pts) => Z.push(line(pts, { sel: S.view === "detail" && S.focus === i ? 1 : 0 }))));
  if (S.view === "detail") {
    S.floodBand = smoothBand();
    F.push(...floodLines(S.floodBand));
    S.stops.forEach((i, r) => {
      const g = S.groups[i];
      RK.push(point(grpPoint(g), { r: r + 1, i, sel: S.focus === i ? 1 : 0 }));
    });
  }
  if (planMode && S.res.plans.length) {
    const p = S.res.plans[S.planSel];
    S.res.stops.forEach((s) => M.push(point(s.pt, { icon: "cut" })));
    p.hops.forEach((h, k) => {
      if (h.type === "truck") {
        // 緊急輸送道路・重要物流道路（とフェリー）は橙、指定のない道は灰色
        for (const [a, b, t] of h.road.runs) if (b > a) PT.push(line(h.road.pts.slice(a, b + 1), { none: t === 0 ? 1 : 0 }));
      } else if (h.orig) {
        // 予定の列車で、最初の止まる区間の手前の駅まで
        S.geo.legs.forEach((l) => {
          const b = Math.min(l.shape.len, h.toOff - l.off);
          if (b > 0.05) PR.push(line(b >= l.shape.len ? l.shape.pts : slice(l.shape.pts, l.shape.cum, 0, b)));
        });
      } else tripGeometry(h.trip).legs.forEach((l) => PR.push(line(l.shape.pts)));
      // 列車とトラックの積み替え
      const nx = p.hops[k + 1];
      if (nx) {
        const c = DATA.byCode[h.to];
        M.push(point([c.lon, c.lat], { icon: "swap", label: `${shortName(h.to)}${nx.type === "truck" ? "で降ろす" : "で列車へ"}` }));
      }
    });
  }
}

// 洪水浸水想定区域の面の色（ハザードマップポータルの凡例）
const DOSHA_SW = [["E6C832", "土石流"], ["FAE600", "急傾斜地"], ["FF9900", "地すべり"], ["FA2800", "特別警戒区域"]];
const FLOOD_SW = [["F7F5A9", "0.5m 未満"], ["FFD8C0", "〜3m"], ["FFB7B7", "〜5m"], ["FF9191", "〜10m"], ["F285C9", "〜20m"], ["DC7ADC", "20m 以上"]];
function legend() {
  const el = $("legend");
  const rows = [], narrow = window.innerWidth <= 900;
  if (S.geo && S.view === "plan" && S.res) {
    rows.push(`<div><span class="ln" style="background:#0b7285"></span>列車　<span class="ln" style="background:#0b7285;opacity:.35"></span>普段の経路　<span class="it"><span class="ic ic-alert-outline c-f3"></span>止まる見込み</span></div>`);
    rows.push(`<div>代わりのトラック<br><span class="it"><span class="ln dash"></span>緊急輸送道路・重要物流道路</span>　<span class="it"><span class="ln dash none"></span>指定なし</span></div>`);
  } else if (S.geo) {
    rows.push(`<div><span class="ln" style="background:#0b7285"></span>コンテナ列車の経路</div>`);
    if (S.trip.L.some((l) => l[1] === "0")) rows.push(`<div><span class="ln" style="background:#e8590c"></span>駅とのトラック便</div>`);
  }
  if (S.geo && S.view === "detail") {
    rows.push(`<div><span class="ln" style="background:${FL3_COL}"></span>浸水3m以上</div>`, `<div><span class="ln" style="background:${FCOL[4]}"></span>土砂</div>`);
    if (S.stops.length) rows.push(`<div><span class="zone"><span class="dot" style="background:${RISK_COL}"></span></span>リスク区間</div>`);
  }
  const scale = (ttl, list) => `<div class="sw"><span class="sw-t">${ttl}（mm）</span>${list.slice().reverse().map(([v, c]) => `<span><i style="background:rgb(${c.join(",")})"></i>${v}</span>`).join("")}</div>`;
  if (S.R && $("ly-acc").checked) rows.push(scale("24時間雨量", ACC_COLORS));
  if (S.R && $("ly-rain").checked) rows.push(scale("1時間雨量", RAIN_COLORS));

  el.innerHTML = rows.join("");
}

// ------------------------------------------------------------------ はじまり
// 発・着の駅と時間帯を入れる。はじめは SAMPLES[0]（福岡タ → 東京タ の夕方 17:07 発。いちばん長い幹線で、年に数回の豪雨では山口・広島・東海の 3 地点で止まる見込みになる）
async function pick(s) {
  $("from").value = s.from; await optionsTo();
  $("to").value = s.to; await optionsBand();
  if (!$("band").options[s.band].disabled) $("band").value = String(s.band);
}
async function main() {
  PaneWeather.init($("pane"));
  await loadBase();
  optionsFrom();
  $("scen").innerHTML = SCEN.map((c, i) => `<option value="${i}">${c.name}</option>`).join("");
  const qs = new URLSearchParams(location.search), q = qs.get("sample");
  // はじめは「年に数回の豪雨」。確かめる用に ?scen=0・1 でも選べる
  $("scen").value = /^[01]$/.test(qs.get("scen") || "") ? qs.get("scen") : "1";
  S.scen = +$("scen").value; scenIcon();
  $("scen").onchange = async () => {
    stopPlay();
    S.scen = +$("scen").value; scenIcon();
    if (!S.trip) return;
    const t = S.trip;
    await applyScen();
    if (S.trip !== t) return;
    // 代替経路を見ている地点がこの雨でも止まる見込みなら、そのまま。そうでなければ経路の詳細情報に戻す
    if (S.view === "plan" && S.focus != null) { drawSim(); return; }
    go("detail", { fit: S.view === "plan" });
  };
  $("t").oninput = () => { stopPlay(); S.t = +$("t").value; drawSim(); };
  $("play").onclick = togglePlay;
  // 確かめる用に ?sample=1 などで、はじめの発・着・出発を変えられる（画面には出さない）
  await pick(SAMPLES[q !== null && SAMPLES[+q] ? +q : 0]);
  $("from").onchange = async () => { await optionsTo(); autoRun(); };
  $("to").onchange = async () => { await optionsBand(); autoRun(); };
  $("band").onchange = () => autoRun();
  loadScenario(S.scen);  // 雨のデータは地図と並べて読み始めておく
  await initMap();
  // 地図を用意しているあいだに発・着を選び直して経路が出ていたら、地図に描き直す
  if (S.trip) go(S.view);
  else { drawMap(); legend(); autoRun(); }
}
main();
