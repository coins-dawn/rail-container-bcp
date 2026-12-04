// 画面: 条件の入力・4 つの段階（普段 → 止まるかもしれない場所 → 止まったときの計画 → 事前協議のメモ）・地図
"use strict";

const S = { trip: null, geo: null, step: 0, sections: [], groups: [], top: [], cut: null, res: null, planSel: 0, risk: null, floodRoad: {} };
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const CLS = { 1: "0.5m 未満", 2: "0.5〜3m", 3: "3m 以上" };
const FCOL = { 1: "#e9c46a", 2: "#f4a261", 3: "#d62828", 4: "#8a5a2b" };  // 4: 土砂災害警戒区域（線路の上）
const NONE_COL = "#6c757d";  // 代わりのトラックの、緊急輸送道路・重要物流道路でない所
// 地図の文字。OpenFreeMap の文字のデータにある書体を指定する（既定の Open Sans は無く、英数字が出ない）
const FONT = ["Noto Sans Regular"];
const STEPS = ["普段", "危ない区間", "代替案", "協議メモ"];

// サンプル: 発・着・列車（出線の時刻）・止める地点（任意）
const SAMPLES = [
  { label: "東京タ → 福岡タ（山陽線の広島の東で止まったら）", from: "4505", to: "9019", out: "22:06", cutAt: [132.655, 34.428] },
  { label: "福岡タ → 東京タ（東海道線で止まったら）", from: "9019", to: "4505", out: "17:07", cutAt: null },
  { label: "札幌タ → 東京タ", from: "1525", to: "4505", out: null, cutAt: null },
  { label: "名古屋タ → 福岡タ", from: "5410", to: "9019", out: null, cutAt: null },
];

// ------------------------------------------------------------------ 入力
function optionsFrom() {
  const has = DATA.stations.filter((s) => s.cargo);
  $("from").innerHTML = `<option value="">選んでください</option>` + has.map((s) => `<option value="${s.c}">${esc(s.n)}${s.k !== "station" ? "（拠点）" : ""}</option>`).join("");
}
async function optionsTo() {
  const f = $("from").value, keep = $("to").value;
  $("to").innerHTML = ""; $("trip").innerHTML = ""; $("go").disabled = true;
  if (!f) return;
  const r = await routesFrom(f);
  const dests = Object.keys(r).sort((a, b) => sName(a).localeCompare(sName(b), "ja"));
  $("to").innerHTML = `<option value="">選んでください（${dests.length} 駅）</option>` + dests.map((c) => `<option value="${c}">${esc(sName(c))}</option>`).join("");
  // 発の駅を選び直しても、そこから行ける着の駅ならそのまま残す
  if (keep && r[keep]) { $("to").value = keep; await optionsTrip(); }
}
// 発・着の駅を変えたら、前の結果は消して、地図のピンを選んだ駅に合わせる
function clearResult() {
  if (S.trip) {
    Object.assign(S, { trip: null, geo: null, step: 0, sections: [], groups: [], top: [], cut: null, res: null, planSel: 0, risk: null, floodRoad: {}, truckFlood: null, normalTruck: null });
    $("stepper").hidden = true; show("v-empty");
  }
  drawMap(); legend();
}
// 左ペインで選んだときは、S・G のピンが地図の見える所に入るように動かす（地図で押したときは動かさない）
function showPins() {
  if (!map) return;
  const ll = [$("from").value, $("to").value].filter(Boolean).map((c) => [DATA.byCode[c].lon, DATA.byCode[c].lat]);
  if (!ll.length) return;
  const el = map.getContainer(), left = window.innerWidth > 900 ? $("mid").getBoundingClientRect().right : 0;
  const seen = (p) => { const q = map.project(p); return q.x > left + 30 && q.x < el.clientWidth - 30 && q.y > 70 && q.y < el.clientHeight - 30; };
  if (ll.every(seen)) return;
  const b = ll.reduce((bb, p) => bb.extend(p), new maplibregl.LngLatBounds(ll[0], ll[0]));
  const pad = fitPad(80, 60); pad.bottom += window.innerWidth > 900 ? 70 : 110;  // 下は凡例のぶん空ける
  map.fitBounds(b, { padding: pad, duration: 600, maxZoom: ll.length > 1 ? 8 : Math.max(map.getZoom(), 5.5) });
}
async function setFrom(c) { $("from").value = c; await optionsTo(); clearResult(); }
async function setTo(c) { $("to").value = c; await optionsTrip(); clearResult(); }
async function optionsTrip() {
  const f = $("from").value, t = $("to").value;
  $("trip").innerHTML = ""; $("go").disabled = true;
  if (!f || !t) return;
  const list = (await routesFrom(f))[t] || [];
  $("trip").innerHTML = list.map((r, i) => {
    const n = r.L.filter((l) => l[1] !== "0").length;
    return `<option value="${i}">${fmtHM(r.o)} 発 → ${fmtT(r.h)} 着・${n > 1 ? `乗継 ${n - 1} 回` : "直通"}</option>`;
  }).join("");
  $("go").disabled = list.length === 0;
}

// ------------------------------------------------------------------ 段階
function renderStepper() {
  const el = $("stepper");
  el.hidden = !S.trip;
  el.innerHTML = STEPS.map((t, i) => {
    const ok = i <= 1 || (i === 2 && S.cut) || (i === 3 && S.res);
    return `${i ? '<span class="arrow">›</span>' : ""}<button data-s="${i}" class="${S.step === i ? "on" : ""}" ${ok ? "" : "disabled"}>${i + 1} ${t}</button>`;
  }).join("");
  el.querySelectorAll("button").forEach((b) => b.onclick = () => go(+b.dataset.s));
}
function show(id) { ["v-empty", "v-normal", "v-risk", "v-plan", "v-memo"].forEach((v) => $(v).hidden = v !== id); }
function go(step) {
  S.step = step; renderStepper();
  [renderNormal, renderRisk, renderPlan, renderMemo][step]();
  $("res-body").scrollTop = 0;
  if (window.innerWidth <= 900) document.querySelector(".mapwrap").scrollIntoView({ behavior: "smooth", block: "start" });
  drawMap(); legend();
  if (step === 2) fitPlan(); else if (step < 2 && S.geo) fitRoute();
}

async function run(trip, cutAt) {
  S.trip = trip; S.geo = tripGeometry(trip); S.cut = null; S.res = null; S.planSel = 0; S.risk = null; S.floodRoad = {}; S.truckFlood = null; S.truckDosha = null; S.normalTruck = null;
  S.sections = hazardSections(S.geo);
  S.groups = groupSections(S.sections);
  S.top = topGroups(S.groups, 5);
  if (cutAt) {
    const c = nearestOnRoute(cutAt);
    if (c) S.cut = c;
  }
  go(0);
  if (S.cut && await computePlans()) renderStepper();
  checkRisk();
}

// 普段の運び方
// 遅れ・早まりの短い書き方（+6時間19分 / −1時間 / ±0）
function fmtDelayS(min) { return Math.abs(min) < 1 ? "±0" : (min < 0 ? "−" : "+") + fmtDur(Math.abs(min)); }
function delayBadge(min) { return `<span class="delay ${min > 0 ? "late" : "early"}">${fmtDelayS(min)}</span>`; }
// 駅ごとの時刻と、そのあいだの列車・トラック便（乗換案内の形）
function legRows(trip) {
  const L = trip.L, out = [];
  const st = (t, ic, name, sub) => out.push(`<li class="st"><span class="tm">${t != null ? fmtT(t) : "—"}</span><span class="ic ic-${ic} c-rail"></span><span><b>${esc(name)}</b>${sub ? ` <span class="d">${sub}</span>` : ""}</span></li>`);
  const lg = (tr) => out.push(`<li class="lg"><span></span><span class="ic ic-${tr === "0" ? "truck c-truck" : "train-car-container c-rail"}"></span><span class="d">${tr === "0" ? "トラック便" : `${esc(tr)} 列車`}</span></li>`);
  st(trip.o, "warehouse", shortName(L[0][0]), "発");
  L.forEach(([a, tr, , dep], i) => {
    if (i > 0) {
      const prev = L[i - 1][4], wait = dep != null && prev != null ? dep - prev : null;
      st(prev ?? dep, "transit-transfer", shortName(a), wait != null && wait > 0 ? `乗継 ${fmtDur(wait)}` : "");
    }
    lg(tr);
  });
  st(trip.h, "flag-checkered", shortName(L[L.length - 1][2]), "着");
  return `<ul class="steps">${out.join("")}</ul>`;
}

async function renderNormal() {
  show("v-normal");
  const t = S.trip, o = t.L[0][0], d = t.L[t.L.length - 1][2];
  const road = await roadRoute(o, d);
  if (S.trip !== t) return;
  const dr = road ? truckDrive(t.o, road) : null;
  S.normalTruck = road ? { road, dr } : null;
  const n = t.L.filter((l) => l[1] !== "0").length;
  $("v-normal").innerHTML = `
    <div class="sum rail">
      <div class="sum-h"><span class="ic ic-train-car-container"></span>鉄道コンテナ</div>
      <div class="sum-t">${fmtT(t.h)}<small>着</small></div>
      <div class="meta"><span>${fmtDur(t.h - t.o)}</span><span>${Math.round(S.geo.len)}km</span><span>${n > 1 ? `乗継 ${n - 1} 回` : "直通"}</span></div>
      ${legRows(t)}
    </div>
    ${road ? `<div class="sum truck">
      <div class="sum-h"><span class="ic ic-truck"></span>同じ時刻にトラックで出したら</div>
      <div class="sum-t">${fmtT(dr.arr)}<small>着</small>${delayBadge(dr.arr - t.h)}</div>
      <div class="meta"><span>${Math.round(road.km)}km</span><span>運転 ${fmtDur(dr.drive)}</span>${dr.rests ? `<span>休息 ${dr.rests} 回</span>` : ""}${road.ferries.map(([nm]) => `<span>${esc(nm)} フェリー</span>`).join("")}</div>
    </div>` : ""}
    <button class="next" id="to-risk">危ない区間を見る<span class="ic ic-chevron-right"></span></button>`;
  $("to-risk").onclick = () => go(1);
}

// 止まるかもしれない場所
function placeLabel(legIdx, km) {
  const leg = S.geo.legs[legIdx];
  const near = leg.shape.near.filter(([c]) => DATA.byCode[c].k === "station");
  let a = near[0], b = near[near.length - 1];
  for (const n of near) { if (n[1] <= km) a = n; if (n[1] > km) { b = n; break; } }
  return `${shortName(a[0])}〜${shortName(b[0])}`;
}
function secLabel(s) { return placeLabel(s.leg, (s.from + s.to) / 2); }
function groupSections(secs) {
  const out = [];
  for (const s of secs) {
    const label = secLabel(s), off = S.geo.legs[s.leg].off;
    const g = out.length && out[out.length - 1].label === label && out[out.length - 1].leg === s.leg ? out[out.length - 1] : null;
    const w = s.km3 + s.kd + s.km / 10;  // 止める地点は、深い浸水か土砂の区間がいちばん長い所
    if (g) { g.km += s.km; g.km3 += s.km3; g.kd += s.kd; g.max = Math.max(g.max, s.max); g.to = off + s.to; if (w > g.best) { g.best = w; g.cut = { leg: s.leg, km: (s.from + s.to) / 2 }; } }
    else out.push({ label, leg: s.leg, km: s.km, km3: s.km3, kd: s.kd, max: s.max, from: off + s.from, to: off + s.to, best: w, cut: { leg: s.leg, km: (s.from + s.to) / 2 } });
  }
  return out;
}
function topGroups(groups, n) {
  // 深い浸水（3m 以上）の想定と、土砂災害警戒区域を通る長さの合計が長い順。同じなら 0.5m 以上の浸水の長さの順
  const w = (g) => g.km3 + g.kd;
  return groups.map((g, i) => i).sort((x, y) => (w(groups[y]) - w(groups[x])) || (groups[y].km - groups[x].km)).slice(0, n);
}
// 区間の色: 3m 以上の浸水が 0.5km 以上なら赤、土砂のほうが長ければ茶、それ以外は橙
function grpClass(g) { return g.km3 >= 0.5 ? 3 : g.kd > g.km ? 4 : 2; }
function grpChips(g) {
  const c = [];
  if (g.km3 >= 0.1) c.push(`<span class="chip f3">浸水3m以上 ${g.km3.toFixed(1)}km</span>`);
  else if (g.km >= 0.1) c.push(`<span class="chip f2">浸水 ${g.km.toFixed(1)}km</span>`);
  if (g.kd >= 0.1) c.push(`<span class="chip fd">土砂 ${g.kd.toFixed(1)}km</span>`);
  return c.join("");
}
function renderRisk() {
  show("v-risk");
  const groups = S.groups, top = S.top;
  $("v-risk").innerHTML = `
    <div class="now" id="risk-now">${riskSummary()}</div>
    <div class="cap">浸水・土砂の想定が長い区間</div>
    <div id="sec-list">${groups.length ? top.map((i, r) => { const g = groups[i]; return `
      <button class="sec ${S.cut && S.cut.grp === i ? "sel" : ""}" data-i="${i}">
        <span class="rank f${grpClass(g) === 4 ? "d" : grpClass(g)}">${r + 1}</span>
        <span class="sec-b"><span class="ttl">${esc(g.label)}</span><span class="chips">${grpChips(g)}</span></span>
        <span class="ic ic-chevron-right"></span>
      </button>`; }).join("") : `<p class="empty">想定のある区間はありません</p>`}</div>
    <p class="hint"><span class="ic ic-gesture-tap"></span>地図の線を押すと、どこでも止められます</p>`;
  $("v-risk").querySelectorAll(".sec").forEach((b) => b.onclick = () => pickGroup(+b.dataset.i));
}
async function pickGroup(i) {
  const g = S.groups[i];
  S.cut = { leg: g.cut.leg, km: g.cut.km, grp: i };
  if (await computePlans()) go(2);
}
function riskSummary() {
  const head = `<span class="ic ic-weather-pouring"></span><b>今の雨</b>`;
  if (!S.risk) return `${head}<span class="d">読み込み中…</span>`;
  if (S.risk.err) return `${head}<span class="d">読み込めませんでした</span>`;
  const lv = Math.max(0, ...Object.values(S.risk.res).flatMap((r) => Object.keys(r.km).map(Number)));
  const name = { 2: "注意", 3: "警戒", 4: "危険", 5: "災害切迫" };
  const t = `<span class="d">${jmaTimeLabel(S.risk.time)}</span>`;
  if (lv >= 3) return `${head}<span class="chip f3">経路の近くが「${name[lv]}」</span>${t}`;
  if (lv === 2) return `${head}<span class="chip f1">経路の近くが「注意」</span>${t}`;
  return `${head}<span class="chip ok">落ち着いている</span>${t}`;
}
async function checkRisk() {
  const t = S.trip;
  try {
    const pts = S.geo.legs.flatMap((l) => l.tr === "0" ? [] : l.shape.pts);
    S.risk = await riskOnLine(pts);
    if (!S.risk) S.risk = { err: true };
  } catch (e) { S.risk = { err: true }; }
  if (S.trip !== t) return;
  if ($("risk-now")) $("risk-now").innerHTML = riskSummary();
  drawMap();
}

// 止まったときの計画
async function computePlans() {
  const t = S.trip;
  const res = await buildPlans(t, S.geo, S.cut);
  if (S.trip !== t) return false;
  S.res = res; S.planSel = 0;
  S.res.plans.forEach((p) => Promise.all([floodOnLine(p.road.pts), doshaOnLine(p.road.pts)])
    .then(([r, rd]) => { p.flood = r.km; p.dosha = rd.km; if (S.step === 2 && S.res === res) renderPlan(); }));
  return true;
}
const PLAN_TXT = {
  A: { tag: "区間だけトラック", ic: "swap-horizontal" },
  B: { tag: "届け先までトラック", ic: "truck" },
  C: { tag: "最初からトラック", ic: "truck-fast" },
};
function planTitle(p) {
  if (p.kind === "A") return `${shortName(p.X)} で降ろし、${shortName(p.Y)} までトラック、そこから列車`;
  if (p.kind === "B") return `${shortName(p.X)} で降ろし、${shortName(p.Y)} までトラック`;
  return `はじめから ${shortName(p.X)} → ${shortName(p.Y)} をトラックで`;
}
// 駅 ―トラック― 駅 ―列車― 駅 の並び
function planRoute(p) {
  const pt = (c) => `<span class="pt">${esc(shortName(c))}</span>`;
  const seg = (ic, cls, txt) => `<span class="seg ${cls}"><span class="ic ic-${ic}"></span>${txt}</span>`;
  const dest = S.trip.L[S.trip.L.length - 1][2];
  let h = pt(p.X) + seg("truck", "t", `${Math.round(p.road.km)}km・${fmtDur(p.drive.drive)}`) + pt(p.Y);
  if (p.kind === "A" && p.rail2) h += seg("train-car-container", "r", `${fmtHM(p.o2)} 発`) + pt(dest);
  return h;
}
function planChips(p) {
  const c = [];
  const pc = Math.round(p.road.prio * 100);
  c.push(`<span class="chip ${pc >= 95 ? "ok" : "none"}" title="緊急輸送道路・重要物流道路を通る割合">緊急輸送道路 ${pc}%</span>`);
  if (p.drive.rests) c.push(`<span class="chip none">休息 ${p.drive.rests} 回</span>`);
  p.road.ferries.forEach(([nm]) => c.push(`<span class="chip none">${esc(nm)} フェリー</span>`));
  if (!p.flood) c.push(`<span class="chip none">浸水・土砂を確認中…</span>`);
  else {
    const k3 = p.flood[3] || 0, kf = k3 + (p.flood[2] || 0), kd = (p.dosha[1] || 0) + (p.dosha[2] || 0);
    if (kf >= 0.1) c.push(`<span class="chip f${k3 >= 0.1 ? 3 : 2}" title="0.5m 以上の浸水想定（うち 3m 以上 ${k3.toFixed(1)}km）">浸水 ${kf.toFixed(1)}km</span>`);
    if (kd >= 0.1) c.push(`<span class="chip fd" title="土砂災害警戒区域">土砂 ${kd.toFixed(1)}km</span>`);
    if (kf < 0.1 && kd < 0.1) c.push(`<span class="chip ok">浸水・土砂なし</span>`);
  }
  return c.join("");
}
function renderPlan() {
  show("v-plan");
  if (!S.res) { $("v-plan").innerHTML = ""; return; }
  const plans = S.res.plans;
  $("v-plan").innerHTML = `
    <div class="cut"><span class="ic ic-alert-outline"></span><b>${esc(placeLabel(S.cut.leg, S.cut.km))}</b>で止まったら</div>
    <div class="base"><span class="ic ic-train-car-container"></span>普段<b>${fmtT(S.trip.h)}</b>着</div>
    ${plans.map((p, i) => `
      <button class="plan ${S.planSel === i ? "sel" : ""}" data-i="${i}">
        <span class="plan-h"><span class="ic ic-${PLAN_TXT[p.kind].ic}"></span>${PLAN_TXT[p.kind].tag}</span>
        <span class="sum-t">${fmtT(p.hand)}<small>着</small>${delayBadge(p.delay)}</span>
        <span class="route">${planRoute(p)}</span>
        <span class="chips">${planChips(p)}</span>
      </button>`).join("")}
    <button class="next" id="to-memo">協議メモにする<span class="ic ic-chevron-right"></span></button>
    <button class="next alt" id="back-risk">止まる場所を選び直す</button>`;
  $("v-plan").querySelectorAll(".plan").forEach((b) => b.onclick = () => { S.planSel = +b.dataset.i; renderPlan(); drawMap(); legend(); fitPlan(); });
  $("to-memo").onclick = () => go(3);
  $("back-risk").onclick = () => go(1);
}

// 事前協議のメモ
function memoText() {
  const t = S.trip, o = t.L[0][0], d = t.L[t.L.length - 1][2];
  const p = S.res.plans[S.planSel], leg = S.geo.legs[S.cut.leg];
  const worst = Math.max(...S.res.plans.map((x) => x.delay));
  return { o, d, p, leg, worst };
}
function renderMemo() {
  show("v-memo");
  if (!S.res) return;
  const { o, d, p } = memoText();
  const alt = S.res.plans.filter((x) => x !== p);
  const fill = `<span class="fill">　</span>`;
  $("v-memo").innerHTML = `
    <div class="memo" id="memo">
      <h3>事前協議メモ</h3>
      <dl>
        <dt>運び方</dt><dd>${esc(shortName(o))} → ${esc(shortName(d))}（${fmtHM(S.trip.o)} 発・${fmtT(S.trip.h)} 着）</dd>
        <dt>止まる所</dt><dd>${esc(placeLabel(S.cut.leg, S.cut.km))}</dd>
        <dt>第一案</dt><dd><b>${esc(planTitle(p))}</b><br>${fmtT(p.hand)} 着（${fmtDelayS(p.delay)}）</dd>
        <dt>ほかの案</dt><dd>${alt.map((x) => `${esc(PLAN_TXT[x.kind].tag)}（${fmtDelayS(x.delay)}）`).join("<br>")}</dd>
      </dl>
      <h3>決めておくこと</h3>
      <ol>
        <li>切り替えの合図 ${fill}<span class="d">例: キキクルで経路の近くが「警戒」</span></li>
        <li>トラック ${esc(shortName(p.X))} → ${esc(shortName(p.Y))}（${Math.round(p.road.km)}km）1 日 ${fill} 台・手配先 ${fill}</li>
        ${p.road.ferries.length ? `<li>フェリーの予約（${p.road.ferries.map(([n]) => esc(n)).join("・")}）</li>` : ""}
        ${p.road.kmNone >= 1 ? `<li>指定のない道 ${Math.round(p.road.kmNone)}km の回り道 ${fill}</li>` : ""}
        <li>荷役できるか: ${esc(shortName(p.X))}${p.kind === "A" ? `・${esc(shortName(p.Y))}` : ""}</li>
        <li>着荷主の了解: ${fmtDelayS(p.delay)} まで</li>
        <li>増える費用の分担 ${fill}</li>
        <li>連絡の順: JR貨物 → 通運事業者 → 荷主 → 着荷主</li>
      </ol>
    </div>
    <div class="row-btn">
      <button id="print"><span class="ic ic-printer"></span>印刷</button>
      <button id="copy"><span class="ic ic-content-copy"></span>コピー</button>
    </div>`;
  $("print").onclick = () => window.print();
  $("copy").onclick = async () => {
    const txt = $("memo").innerText;
    try { await navigator.clipboard.writeText(txt); $("copy").innerHTML = '<span class="ic ic-content-copy"></span>コピーしました'; } catch (e) { /* 使えない環境では何もしない */ }
  };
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
    `<a href="https://ckan.odpt.org/dataset/jrfreight_chonly_container" target="_blank" rel="noopener">ODPT（JR貨物 コンテナ時刻表）</a>・<a href="https://disaportal.gsi.go.jp/" target="_blank" rel="noopener">ハザードマップポータル</a>・<a href="https://www.jma.go.jp/bosai/risk/" target="_blank" rel="noopener">気象庁</a>・<a href="about.html">出典</a>` }), "bottom-right");
  await new Promise((r) => map.on("load", r));
  // 出典は「i」に畳んでおく（開いたままだと凡例に重なる）
  document.querySelectorAll(".maplibregl-ctrl-attrib").forEach((e) => e.classList.remove("maplibregl-compact-show"));
  for (const [k, [l, f, st]] of Object.entries(PIN)) map.addImage(`pin-${k}`, await letterPin(l, f, st), { pixelRatio: 2 });
  map.addImage("cut", await badge("alert-outline", "#fff", "#d62828", 36));
  map.addImage("swap", await badge("swap-horizontal", "#fff", "#e8590c", 30));

  map.addSource("flood-tiles", { type: "raster", tiles: [FLOOD_TILE], tileSize: 256, maxzoom: 17, attribution: "洪水浸水想定区域: ハザードマップポータルサイト" });
  map.addLayer({ id: "flood-tiles", type: "raster", source: "flood-tiles", paint: { "raster-opacity": 0.6 }, layout: { visibility: $("ly-flood").checked ? "visible" : "none" } });
  DOSHA_TILES.forEach((url, i) => {
    map.addSource(`dosha-${i}`, { type: "raster", tiles: [url], tileSize: 256, maxzoom: 15, attribution: i ? undefined : "土砂災害警戒区域: ハザードマップポータルサイト" });
    // 引いたときの画像は区域が塊になって浸水の色と紛らわしいので、寄せたときだけ出す
    map.addLayer({ id: `dosha-${i}`, type: "raster", source: `dosha-${i}`, minzoom: 8, paint: { "raster-opacity": 0.7 }, layout: { visibility: $("ly-dosha").checked ? "visible" : "none" } });
  });

  // 全国の線路
  const net = [];
  for (const [k, s] of Object.entries(DATA.segs)) if (!s.truck && !s.rough) net.push(line(decodePolyline(s.p)));
  map.addSource("net", { type: "geojson", data: fc(net) });
  map.addLayer({ id: "net", type: "line", source: "net", paint: { "line-color": "#8aa4ab", "line-width": ["interpolate", ["linear"], ["zoom"], 4, 0.8, 9, 2], "line-opacity": 0.7 } });

  for (const id of ["route", "route-flood", "plan-rail", "plan-truck", "marks", "ranks"]) map.addSource(id, { type: "geojson", data: fc([]) });
  map.addLayer({ id: "route-case", type: "line", source: "route", layout: { "line-cap": "round", "line-join": "round" }, paint: { "line-color": "#fff", "line-width": 8 } });
  map.addLayer({ id: "route", type: "line", source: "route", layout: { "line-cap": "round", "line-join": "round" },
    paint: { "line-color": ["case", ["==", ["get", "truck"], 1], "#e8590c", "#0b7285"], "line-width": 4.5, "line-opacity": ["case", ["==", ["get", "dim"], 1], 0.35, 1] } });
  map.addLayer({ id: "route-flow", type: "line", source: "route", filter: ["!=", ["get", "dim"], 1], layout: { "line-cap": "butt" }, paint: { "line-color": "#fff", "line-width": 1.6, "line-dasharray": [0.5, 3] } });
  map.addLayer({ id: "route-flood", type: "line", source: "route-flood", layout: { "line-cap": "round" },
    paint: { "line-color": ["match", ["get", "c"], 3, FCOL[3], 2, FCOL[2], 4, FCOL[4], FCOL[1]], "line-width": ["match", ["get", "c"], 3, 9, 2, 8, 4, 8, 6] } });
  map.addLayer({ id: "plan-rail", type: "line", source: "plan-rail", layout: { "line-cap": "round" }, paint: { "line-color": "#0b7285", "line-width": 4.5 } });
  map.addLayer({ id: "plan-truck-case", type: "line", source: "plan-truck", layout: { "line-cap": "round" }, paint: { "line-color": "#fff", "line-width": 7 } });
  map.addLayer({ id: "plan-truck", type: "line", source: "plan-truck", layout: { "line-cap": "round" },
    paint: { "line-color": ["case", ["==", ["get", "none"], 1], NONE_COL, "#e8590c"], "line-width": 4, "line-dasharray": [2, 1.2] } });

  map.addSource("stations", { type: "geojson", data: fc(DATA.stations.map((s) => point([s.lon, s.lat], { n: shortName(s.c), k: s.k, c: s.c }))) });
  map.addLayer({ id: "stations", type: "circle", source: "stations",
    paint: { "circle-radius": ["interpolate", ["linear"], ["zoom"], 4, 2, 9, 5], "circle-color": ["case", ["==", ["get", "k"], "station"], "#0b7285", "#fff"], "circle-stroke-color": "#0b7285", "circle-stroke-width": 1.2 } });
  map.addLayer({ id: "stations-label", type: "symbol", source: "stations", minzoom: 7,
    layout: { "text-field": ["get", "n"], "text-font": FONT, "text-size": 11, "text-offset": [0, 1.1], "text-anchor": "top" }, paint: { "text-color": "#095c6b", "text-halo-color": "#fff", "text-halo-width": 1.5 } });

  map.addLayer({ id: "marks", type: "symbol", source: "marks",
    layout: { "icon-image": ["get", "icon"], "icon-anchor": ["case", ["in", "pin", ["get", "icon"]], "bottom", "center"], "icon-allow-overlap": true, "text-field": ["get", "label"], "text-font": FONT, "text-size": 12, "text-offset": [0, 0.9], "text-anchor": "top", "text-optional": true },
    paint: { "text-color": "#1f2933", "text-halo-color": "#fff", "text-halo-width": 2 } });

  // 止まるかもしれない場所の順位（上位 5 つ）
  map.addLayer({ id: "ranks", type: "circle", source: "ranks",
    paint: { "circle-radius": 11, "circle-color": ["match", ["get", "c"], 3, FCOL[3], 4, FCOL[4], FCOL[2]], "circle-stroke-color": "#fff", "circle-stroke-width": 2 } });
  map.addLayer({ id: "ranks-label", type: "symbol", source: "ranks",
    layout: { "text-field": ["to-string", ["get", "r"]], "text-font": ["Noto Sans Bold"], "text-size": 13, "text-allow-overlap": true },
    paint: { "text-color": "#fff" } });
  map.on("click", "ranks", (e) => { if (S.step === 1 && e.features.length) { e.preventDefault(); pickGroup(e.features[0].properties.i); } });
  map.on("mouseenter", "ranks", () => map.getCanvas().style.cursor = "pointer");
  map.on("mouseleave", "ranks", () => map.getCanvas().style.cursor = "");

  // 線を押して止める場所を選ぶ
  map.on("click", "route", async (e) => {
    if (!S.geo || S.step > 2 || e.defaultPrevented) return;
    const c = nearestOnRoute([e.lngLat.lng, e.lngLat.lat]);
    if (!c) return;
    S.cut = c; if (await computePlans()) go(2);
  });
  map.on("mouseenter", "route", () => { if (S.geo && S.step <= 2) map.getCanvas().style.cursor = "pointer"; });
  map.on("mouseleave", "route", () => map.getCanvas().style.cursor = "");

  // 駅を押して、発・着の駅に選ぶ（結果を見ているあいだは、経路の線・順位の丸を押したら止める場所を選ぶほうを先にする）
  map.on("click", (e) => {
    if (e.defaultPrevented) return;
    if (S.geo && S.step <= 2 && map.queryRenderedFeatures(e.point, { layers: ["route", "ranks"] }).length) return;
    const cs = stationsAt(e.point);
    if (cs.length) stationPopup(cs[0], cs.slice(1, 6));
  });
  map.on("mousemove", (e) => { if (!S.geo || S.step > 2) map.getCanvas().style.cursor = stationsAt(e.point).length ? "pointer" : ""; });

  // 流れる点
  let dash = 0;
  setInterval(() => { dash = (dash + 1) % 14; if (map.getLayer("route-flow")) map.setPaintProperty("route-flow", "line-dasharray", [0.5 + dash * 0, 3]); }, 1000);
  layerToggles();
}

// 「表示」の項目の横に、面の色の見本
const RISK_SW = [["F2E700", "注意"], ["FF2800", "警戒"], ["AA00AA", "危険"], ["0C000C", "災害切迫"]];
function layerSwatches() {
  const sw = (list) => list.map(([c, t]) => `<i style="background:#${c}" title="${t}"></i>`).join("");
  $("sw-flood").innerHTML = sw(FLOOD_SW);
  $("sw-dosha").innerHTML = sw(DOSHA_SW);
  $("sw-risk").innerHTML = sw(RISK_SW);
}
function layerToggles() {
  layerSwatches();
  const vis = (id, on) => map.getLayer(id) && map.setLayoutProperty(id, "visibility", on ? "visible" : "none");
  $("ly-net").onchange = (e) => vis("net", e.target.checked);
  $("ly-sta").onchange = (e) => { vis("stations", e.target.checked); vis("stations-label", e.target.checked); };
  $("ly-flood").onchange = (e) => { vis("flood-tiles", e.target.checked); legend(); };
  $("ly-dosha").onchange = (e) => { DOSHA_TILES.forEach((_, i) => vis(`dosha-${i}`, e.target.checked)); legend(); };
  $("ly-risk").onchange = async (e) => {
    if (e.target.checked && !map.getSource("risk")) {
      const t = await latestRisk();
      if (!t) { e.target.checked = false; return; }
      map.addSource("risk", { type: "raster", tiles: [riskTileUrl(t, "inund"), riskTileUrl(t, "flood")].slice(0, 1), tileSize: 256, maxzoom: 10, attribution: "キキクル: 気象庁" });
      map.addLayer({ id: "risk", type: "raster", source: "risk", paint: { "raster-opacity": 0.75 } }, "net");
      map.addSource("risk2", { type: "raster", tiles: [riskTileUrl(t, "flood")], tileSize: 256, maxzoom: 10 });
      map.addLayer({ id: "risk2", type: "raster", source: "risk2", paint: { "raster-opacity": 0.9 } }, "net");
    }
    vis("risk", e.target.checked); vis("risk2", e.target.checked); legend();
  };
  $("layers-ttl").onclick = () => $("layers").classList.toggle("open");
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
// 地図の左にペインが重なるので、ポップアップは見えている所に向けて開く
function popupAnchor(ll) {
  const q = map.project(ll), W = map.getContainer().clientWidth, H = map.getContainer().clientHeight;
  const left = window.innerWidth > 900 ? $("mid").getBoundingClientRect().right : 0;
  const v = q.y < H / 2 ? "top" : "bottom", hz = q.x < left + 140 ? "left" : q.x > W - 140 ? "right" : "";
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

function nearestOnRoute(p) {
  if (!S.geo) return null;
  let best = null;
  S.geo.legs.forEach((l, li) => {
    if (l.tr === "0") return;
    const { pts, cum } = l.shape;
    for (let i = 0; i < pts.length; i++) {
      const d = hav(pts[i], p);
      if (!best || d < best.d) best = { d, leg: li, km: cum[i] };
    }
  });
  if (!best || best.d > 30) return null;
  const off = S.geo.legs[best.leg].off;
  const grp = S.groups.findIndex((g) => g.leg === best.leg && off + best.km >= g.from - 1 && off + best.km <= g.to + 1);
  return { leg: best.leg, km: best.km, grp: grp >= 0 ? grp : null };
}

function fitPlan() {
  if (!S.res) return;
  const p = S.res.plans[S.planSel];
  const leg = S.geo.legs[S.cut.leg];
  fitPoints(p.road.pts.concat([pointAt(leg.shape.pts, leg.shape.cum, S.cut.km)]));
}
// 広い画面では左に 2 つのペインが並ぶので、地図の見える所はその右側だけ
function fitPad(wideV, narrowV) {
  if (window.innerWidth <= 900) return { top: narrowV, bottom: narrowV, left: narrowV, right: narrowV };
  const edge = document.getElementById("mid").getBoundingClientRect().right;
  return { top: wideV, bottom: wideV, left: edge + wideV, right: wideV };
}
function fitPoints(pts) {
  const b = pts.reduce((bb, p) => bb.extend(p), new maplibregl.LngLatBounds(pts[0], pts[0]));
  map.fitBounds(b, { padding: fitPad(70, 60), duration: 600, maxZoom: 10 });
}
function fitRoute(extra = []) {
  const pts = S.geo.legs.flatMap((l) => l.shape.pts).concat(extra);
  const b = pts.reduce((bb, p) => bb.extend(p), new maplibregl.LngLatBounds(pts[0], pts[0]));
  map.fitBounds(b, { padding: fitPad(50, 35), duration: 600, maxZoom: 11 });
}

function drawMap() {
  if (!map || !map.getSource("route")) return;
  const R = [], F = [], M = [], PR = [], PT = [], RK = [];
  // S・G のピンは、左で選んでいる発・着の駅
  for (const [k, c] of [["s", $("from").value], ["g", $("to").value]]) {
    if (c) M.push(point([DATA.byCode[c].lon, DATA.byCode[c].lat], { icon: `pin-${k}`, label: shortName(c), c }));
  }
  if (S.geo) drawResult(R, F, M, PR, PT, RK);
  map.getSource("route").setData(fc(R));
  map.getSource("route-flood").setData(fc(F));
  map.getSource("plan-rail").setData(fc(PR));
  map.getSource("plan-truck").setData(fc(PT));
  map.getSource("marks").setData(fc(M));
  map.getSource("ranks").setData(fc(RK.reverse()));
}
function drawResult(R, F, M, PR, PT, RK) {
  const planMode = S.step >= 2 && S.res;
  S.geo.legs.forEach((l) => R.push(line(l.shape.pts, { truck: l.tr === "0" ? 1 : 0, dim: planMode ? 1 : 0 })));
  if (S.step === 1) {
    S.geo.legs.forEach((l) => {
      if (l.tr === "0") return;
      for (const [x, y] of l.shape.ds || []) F.push(line(slice(l.shape.pts, l.shape.cum, x, y), { c: 4 }));
      for (const [x, y, c] of l.shape.fl) if (c >= 2) F.push(line(slice(l.shape.pts, l.shape.cum, x, y), { c }));
    });
    S.top.forEach((i, r) => {
      const g = S.groups[i], l = S.geo.legs[g.cut.leg];
      RK.push(point(pointAt(l.shape.pts, l.shape.cum, g.cut.km), { r: r + 1, i, c: grpClass(g) }));
    });
  }
  if (S.cut) {
    const l = S.geo.legs[S.cut.leg];
    M.push(point(pointAt(l.shape.pts, l.shape.cum, S.cut.km), { icon: "cut", label: "ここで止まったら" }));
  }
  if (planMode) {
    const p = S.res.plans[S.planSel];
    // 緊急輸送道路・重要物流道路（とフェリー）は橙、指定のない道は灰色
    for (const [a, b, t] of p.road.runs) if (b > a) PT.push(line(p.road.pts.slice(a, b + 1), { none: t === 0 ? 1 : 0 }));
    if (p.kind !== "C") {
      // 手前の駅まで列車
      const X = DATA.byCode[S.res.X];
      for (let i = 0; i <= S.cut.leg; i++) {
        const l = S.geo.legs[i];
        if (i < S.cut.leg) PR.push(line(l.shape.pts));
        else {
          const kX = (l.shape.near.find(([c]) => c === S.res.X) || [null, 0])[1];
          if (kX > 0) PR.push(line(slice(l.shape.pts, l.shape.cum, 0, kX)));
        }
      }
      M.push(point([X.lon, X.lat], { icon: "swap", label: `${shortName(S.res.X)}で降ろす` }));
    }
    if (p.kind === "A") {
      const Y = DATA.byCode[p.Y];
      M.push(point([Y.lon, Y.lat], { icon: "swap", label: `${shortName(p.Y)}で列車へ` }));
      if (p.rail2) tripGeometry(p.rail2).legs.forEach((l) => PR.push(line(l.shape.pts)));
    }
  }
}

// 洪水浸水想定区域の面の色（ハザードマップポータルの凡例）
const DOSHA_SW = [["E6C832", "土石流"], ["FAE600", "急傾斜地"], ["FF9900", "地すべり"], ["FA2800", "特別警戒区域"]];
const FLOOD_SW = [["F7F5A9", "0.5m 未満"], ["FFD8C0", "〜3m"], ["FFB7B7", "〜5m"], ["FF9191", "〜10m"], ["F285C9", "〜20m"], ["DC7ADC", "20m 以上"]];
function legend() {
  const el = $("legend");
  const rows = [], narrow = window.innerWidth <= 900;
  if (S.geo && S.step >= 2 && S.res) {
    rows.push(`<div><span class="ln" style="background:#0b7285"></span>列車　<span class="ln" style="background:#0b7285;opacity:.35"></span>普段の経路</div>`);
    rows.push(`<div>代わりのトラック<br><span class="it"><span class="ln dash"></span>緊急輸送道路・重要物流道路</span>　<span class="it"><span class="ln dash none"></span>指定なし</span></div>`);
  } else if (S.geo) {
    rows.push(`<div><span class="ln" style="background:#0b7285"></span>コンテナ列車の経路</div>`);
    if (S.trip.L.some((l) => l[1] === "0")) rows.push(`<div><span class="ln" style="background:#e8590c"></span>駅とのトラック便</div>`);
  }
  if (S.geo && S.step === 1) rows.push(`<div><span class="it"><span class="ln" style="background:${FCOL[3]}"></span>浸水3m以上</span> <span class="it"><span class="ln" style="background:${FCOL[2]}"></span>浸水</span> <span class="it"><span class="ln" style="background:${FCOL[4]}"></span>土砂</span></div>`);

  el.innerHTML = rows.join("");
}

// ------------------------------------------------------------------ はじまり
// はじめに入れておく発・着の駅と列車（東京タ → 福岡タ の 22:06 発。いちばん長い幹線で、途中に深い浸水想定が多い）
const DEFAULT = SAMPLES[0];
async function pick(s) {
  $("from").value = s.from; await optionsTo();
  $("to").value = s.to; await optionsTrip();
  const list = (await routesFrom(s.from))[s.to] || [];
  let k = 0;
  if (s.out) { const j = list.findIndex((r) => fmtHM(r.o) === s.out); if (j >= 0) k = j; }
  $("trip").value = String(k);
  return list[k];
}
async function useSample(i) {
  const s = SAMPLES[i];
  await run(await pick(s), s.cutAt);
}

async function main() {
  await loadBase();
  optionsFrom();
  const q = new URLSearchParams(location.search).get("sample");
  if (q === null) await pick(DEFAULT);
  $("from").onchange = async () => { await optionsTo(); clearResult(); showPins(); };
  $("to").onchange = async () => { await optionsTrip(); clearResult(); showPins(); };
  $("go").onclick = async () => {
    const list = (await routesFrom($("from").value))[$("to").value] || [];
    const trip = list[+$("trip").value];
    if (trip) run(trip, null);
  };
  await initMap();
  if (q !== null) useSample(+q);  // 確かめる用（?sample=0 など。画面には出さない）
  else { drawMap(); legend(); showPins(); }
}
main();
