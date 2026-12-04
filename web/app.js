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
const STEPS = ["普段の運び方", "止まるかもしれない場所", "止まったときの計画", "事前協議のメモ"];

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
  $("from").innerHTML = `<option value="">選んでください</option>` + has.map((s) => `<option value="${s.c}">${esc(s.n)}${s.k !== "station" ? "（トラック便で駅とつなぐ拠点）" : ""}</option>`).join("");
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
    return `<option value="${i}">${fmtHM(r.o)} に出す → ${fmtT(r.h)} に受け取れる（${n > 1 ? `乗り継ぎ ${n - 1} 回` : "乗り継ぎなし"}）</option>`;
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
function legRows(trip) {
  const rows = [];
  const o = trip.L[0][0], d = trip.L[trip.L.length - 1][2];
  rows.push([trip.o, "warehouse", `<b>${esc(sName(o))}</b> にコンテナを出す`, "荷役線に出る時刻（搬入はこれより前）"]);
  trip.L.forEach(([a, tr, b, dep, arr], i) => {
    if (tr === "0") {
      rows.push([dep, "truck", `${esc(shortName(a))} → ${esc(shortName(b))} を<b>トラック便</b>で`, arr != null ? `${fmtT(arr)} 着` : ""]);
    } else {
      if (i > 0 && trip.L[i - 1][1] !== "0") {
        const wait = dep != null && trip.L[i - 1][4] != null ? dep - trip.L[i - 1][4] : null;
        rows.push([trip.L[i - 1][4], "transit-transfer", `${esc(shortName(a))} で乗り継ぎ`, wait != null ? `待ち ${fmtDur(wait)}` : "待ちの時間は不明"]);
      }
      rows.push([dep, "train-car-container", `<b>${esc(tr)} 列車</b> ${esc(shortName(a))} → ${esc(shortName(b))}`, arr != null ? `${fmtT(arr)} 着` : ""]);
    }
  });
  rows.push([trip.h, "flag-checkered", `<b>${esc(sName(d))}</b> で受け取れる`, "引渡しの始まる時刻"]);
  return `<ul class="steps">${rows.map(([t, ic, h, d2]) => `<li><span class="tm">${t != null ? fmtT(t) : "—"}</span><span class="ic ic-${ic} ${ic === "truck" ? "c-truck" : "c-rail"}"></span><span>${h}${d2 ? `<br><span class="d">${d2}</span>` : ""}</span></li>`).join("")}</ul>`;
}

async function renderNormal() {
  show("v-normal");
  const t = S.trip, o = t.L[0][0], d = t.L[t.L.length - 1][2];
  const road = await roadRoute(o, d);
  if (S.trip !== t) return;
  const dr = road ? truckDrive(t.o, road) : null;
  S.normalTruck = road ? { road, dr } : null;
  $("v-normal").innerHTML = `
    <h2><span class="ic ic-train-car-container c-rail"></span>普段の運び方</h2>
    <p class="sub">${esc(sName(o))} → ${esc(sName(d))}。線路 ${Math.round(S.geo.len)}km。</p>
    <div class="box rail"><div class="mt">鉄道コンテナ</div>
      <div class="big">${fmtT(t.h)} に受け取れる</div>
      <div>出してから ${fmtDur(t.h - t.o)}（運転士 1 人で、トラックの数十台ぶん）</div>
      ${legRows(t)}
    </div>
    ${road ? `<div class="box truck"><div class="mt">同じ時刻にトラック 1 台・運転手 1 人で出したら（目安）</div>
      <div class="big">${fmtT(dr.arr)} に着く</div>
      <div>道路 ${Math.round(road.km)}km${ferryTxt(road)}・運転 ${fmtDur(dr.drive)}${dr.rests ? `・途中で 11 時間の休息 ${dr.rests} 回` : ""}</div>
      <div class="d note">トラック運転者の規則（4 時間ごとに 30 分休む・1 日の運転 9 時間まで）を当てた目安です。${road.ferries.length ? `フェリーに乗っている時間は休みとして数え、乗船の手続きに 1 回 ${ASSUME.ferryWait} 分をみています（出航の時刻は考えていません）。` : ""}2 人で乗る・途中で運転手を替える運び方はもっと速く着きます。</div>
    </div>` : ""}
    <p class="note">鉄道の時刻は JR貨物 コンテナ時刻表（2026年3月改正）による平日の目安です。曜日・休日の運休は入っていません。</p>
    <button class="next" id="to-risk">止まるかもしれない場所を見る</button>`;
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
  if (g.km3 >= 0.1) c.push(`<span class="chip f3">浸水 3m 以上 ${g.km3.toFixed(1)}km</span>`);
  else if (g.km >= 0.1) c.push(`<span class="chip f2">浸水 0.5〜3m ${g.km.toFixed(1)}km</span>`);
  if (g.kd >= 0.1) c.push(`<span class="chip fd">土砂 ${g.kd.toFixed(1)}km</span>`);
  return c.join(" ");
}
function renderRisk() {
  show("v-risk");
  const groups = S.groups, top = S.top;
  const riskHtml = riskSummary();
  const rest = groups.length - top.length;
  $("v-risk").innerHTML = `
    <h2><span class="ic ic-map-marker-alert-outline c-f3"></span>止まるかもしれない場所</h2>
    <p class="sub">いちばん大きな雨（想定最大規模）で川があふれたときに浸水が想定される区間と、土砂災害警戒区域を通る区間です。備えを考える場所の候補として見てください。運休の見込みではありません。</p>
    <div class="box"><span class="ic ic-weather-pouring c-rail"></span> <b>今の雨</b>
      <div id="risk-now">${riskHtml}</div></div>
    ${groups.length ? `<p class="sub"><b>深い浸水（3m 以上）の想定と土砂災害警戒区域を通る長さの合計が長い順に、駅と駅のあいだを ${top.length} つ</b>出しています。「ここで止まったら」を 1 つ選んでください。</p>` : ""}
    <div id="sec-list">${groups.length ? top.map((i, r) => { const g = groups[i]; return `
      <button class="sec ${S.cut && S.cut.grp === i ? "sel" : ""}" data-i="${i}">
        <div class="ttl"><span class="rank f${grpClass(g) === 4 ? "d" : grpClass(g)}">${r + 1}</span>${esc(g.label)}</div>
        ${grpChips(g)}
        <div class="d sub">発から ${Math.round(g.from)}〜${Math.round(g.to)}km</div>
      </button>`; }).join("") : `<p class="note">この経路の線路には、0.5m 以上の浸水が想定される区間も、土砂災害警戒区域を通る区間も見つかりませんでした。地図の線を押すと、任意の場所で止めて計画を作れます。</p>`}</div>
    ${rest > 0 ? `<p class="note">ほかに浸水か土砂災害の想定がある駅と駅のあいだが ${rest} あります（地図の色の付いた所）。地図の線を押すと、どこでも止めて計画を作れます。</p>` : ""}
    <p class="note">国土地理院 ハザードマップポータルの「洪水浸水想定区域（想定最大規模）」と「土砂災害警戒区域（土石流・急傾斜地の崩壊・地すべり）」を、線路の上で読んだもの（1 画素およそ 30m）。トンネルの中も地上と同じに数えています。高潮・内水は入っていません。</p>`;
  $("v-risk").querySelectorAll(".sec").forEach((b) => b.onclick = () => pickGroup(+b.dataset.i));
}
async function pickGroup(i) {
  const g = S.groups[i];
  S.cut = { leg: g.cut.leg, km: g.cut.km, grp: i };
  if (await computePlans()) go(2);
}
function ferryTxt(road) {
  return road.ferries.length ? `（うちフェリー ${road.ferries.map(([n, k]) => `${esc(n)} ${Math.round(k)}km`).join("・")}）` : "";
}

function truckFloodHtml() {
  const f = S.truckFlood;
  if (!f) return `<span class="sub">調べています…</span>`;
  const t = S.normalTruck.road, d = S.truckDosha || {};
  return `（${Math.round(t.km)}km）<span class="chip f3">3m 以上</span> ${(f[3] || 0).toFixed(0)}km　<span class="chip f2">0.5〜3m</span> ${(f[2] || 0).toFixed(0)}km　<span class="chip fd">土砂</span> ${((d[1] || 0) + (d[2] || 0)).toFixed(0)}km`;
}
async function checkTruckFlood() {
  if (S.truckFlood || !S.normalTruck) return;
  const [r, rd] = await Promise.all([floodOnLine(S.normalTruck.road.pts), doshaOnLine(S.normalTruck.road.pts)]);
  S.truckFlood = r.km; S.truckDosha = rd.km;
  if ($("truck-flood")) $("truck-flood").innerHTML = `<span class="ic ic-truck c-truck"></span><b>トラックの道</b>（同じ発着）<br>${truckFloodHtml()}`;
}
function riskSummary() {
  if (!S.risk) return `<span class="sub">気象庁のキキクル（浸水害・洪水）を読み込み中…</span>`;
  if (S.risk.err) return `<span class="sub">キキクルを読み込めませんでした。</span>`;
  const lv = Math.max(0, ...Object.values(S.risk.res).flatMap((r) => Object.keys(r.km).map(Number)));
  const name = { 2: "注意", 3: "警戒", 4: "危険", 5: "災害切迫" };
  const t = jmaTimeLabel(S.risk.time);
  if (lv >= 3) return `<span class="chip f3">${name[lv]}</span> 経路の近くに「${name[lv]}」の所があります（${t}）。<b>前もって決めた計画を動かすかを判断する目安</b>です。`;
  if (lv === 2) return `<span class="chip f1">注意</span> 経路の近くに「注意」の所があります（${t}）。今後の情報に気をつけてください。`;
  return `<span class="chip ok">落ち着いています</span> 経路の近くに「注意」以上の所はありません（${t} 時点）。`;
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
  A: { tag: "区間だけトラックで代わりに運ぶ", ic: "swap-horizontal" },
  B: { tag: "手前の駅から届け先までトラック", ic: "truck" },
  C: { tag: "雨の予報の段階でトラックに切り替える", ic: "truck-fast" },
};
function planTitle(p) {
  if (p.kind === "A") return `${shortName(p.X)} で降ろし、${shortName(p.Y)} までトラック、そこから列車`;
  if (p.kind === "B") return `${shortName(p.X)} で降ろし、${shortName(p.Y)} までトラック`;
  return `はじめから ${shortName(p.X)} → ${shortName(p.Y)} をトラックで`;
}
function floodLine(p) {
  const prio = `<div class="risk-line"><span class="chip ${p.road.prio >= 0.95 ? "ok" : "none"}">道</span> 緊急輸送道路・重要物流道路を ${Math.round(p.road.prio * 100)}% 通ります${p.road.kmNone >= 1 ? `（指定のない道 ${Math.round(p.road.kmNone)}km）` : ""}</div>`;
  if (!p.flood) return `${prio}<div class="risk-line">トラックの道の浸水想定・土砂災害警戒区域を調べています…</div>`;
  const k = p.flood, k3 = k[3] || 0, k2 = k[2] || 0, kd = (p.dosha[1] || 0) + (p.dosha[2] || 0);
  const parts = [];
  if (k3 + k2 >= 0.1) parts.push(`浸水想定 ${(k3 + k2).toFixed(1)}km（3m 以上 ${k3.toFixed(1)}km）`);
  if (kd >= 0.1) parts.push(`土砂災害警戒区域 ${kd.toFixed(1)}km`);
  if (!parts.length) return `${prio}<div class="risk-line"><span class="chip ok">災</span> 0.5m 以上の浸水想定も土砂災害警戒区域もほぼありません</div>`;
  return `${prio}<div class="risk-line"><span class="chip f${k3 > 0.1 ? 3 : kd > k2 ? "d" : 2}">災</span> 道の上にも ${parts.join("・")}</div>`;
}
function renderPlan() {
  show("v-plan");
  if (!S.res) { $("v-plan").innerHTML = ""; return; }
  const leg = S.geo.legs[S.cut.leg];
  const cutKm = Math.round(leg.off + S.cut.km);
  const plans = S.res.plans;
  $("v-plan").innerHTML = `
    <h2><span class="ic ic-alert-outline c-f3"></span>止まったときの計画</h2>
    <p class="sub"><b>${esc(placeLabel(S.cut.leg, S.cut.km))} の間</b>（発から ${cutKm}km 地点）で線路が止まったとします。コンテナは手前の <b>${esc(sName(S.res.X))}</b> まで列車で運ばれ、そこで降ろすとします（${fmtT(S.res.tX)} ごろ）。</p>
    <div class="box rail"><div class="mt">普段</div><b>${fmtT(S.trip.h)}</b> に ${esc(shortName(S.trip.L[S.trip.L.length - 1][2]))} で受け取れる</div>
    ${plans.map((p, i) => `
      <button class="plan ${S.planSel === i ? "sel" : ""}" data-i="${i}">
        <span class="tag"><span class="ic ic-${PLAN_TXT[p.kind].ic}"></span>${PLAN_TXT[p.kind].tag}</span>
        <div class="ttl">${esc(planTitle(p))}</div>
        <div><b>${fmtT(p.hand)}</b> に受け取れる　<span class="delay ${p.delay > 0 ? "late" : "early"}">${fmtDelay(p.delay)}</span></div>
        <div class="d sub">トラック ${Math.round(p.road.km)}km${ferryTxt(p.road)}・運転 ${fmtDur(p.drive.drive)}${p.drive.rests ? `・休息 ${p.drive.rests} 回` : ""}${p.kind === "A" && p.rail2 ? `・${esc(shortName(p.Y))} を ${fmtT(p.o2)} に出る列車` : ""}</div>
        ${floodLine(p)}
      </button>`).join("")}
    ${plans.some((p) => p.kind === "A") ? "" : `<p class="note">先の駅から列車に戻る経路が見つからなかったため、「区間だけトラック」は出していません。</p>`}
    <p class="note warn"><b>代わりのトラックは、止まってから集めても足りないことが多い</b>です。2018年の西日本豪雨では、代わりに運べた量は平時の 1〜2 割台でした（国土交通省の資料）。この計画で使うトラックは、前もって通運事業者と押さえておく必要があります。</p>
    <p class="note">降ろす駅は線路から近い貨物駅を機械的に選んでいます。コンテナの荷役ができるか・列車を折り返せるかは、JR貨物・通運事業者に確かめてください。積み替えは 1 回 ${ASSUME.transship} 分としています。</p>
    <button class="next" id="to-memo">事前協議のメモにまとめる</button>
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
  const { o, d, p, leg } = memoText();
  const alt = S.res.plans.filter((x) => x !== p);
  $("v-memo").innerHTML = `
    <h2><span class="ic ic-clipboard-text-outline c-rail"></span>事前協議のメモ</h2>
    <p class="sub">止まる前に、荷主・通運事業者（・着荷主・JR貨物）で話し合っておくことの下書きです。印刷・コピーして持ち寄ってください。</p>
    <div class="memo" id="memo">
      <h3><span class="ic ic-train-car-container c-rail"></span>対象の運び方</h3>
      <div>${esc(sName(o))} → ${esc(sName(d))}／${fmtHM(S.trip.o)} に出して ${fmtT(S.trip.h)} に受け取る</div>
      <h3><span class="ic ic-map-marker-alert-outline c-f3"></span>想定する止まり方</h3>
      <div>${esc(placeLabel(S.cut.leg, S.cut.km))} の間（発から ${Math.round(leg.off + S.cut.km)}km）で線路が止まる</div>
      <h3><span class="ic ic-swap-horizontal c-truck"></span>そのときの運び方（第一案）</h3>
      <div><b>${esc(planTitle(p))}</b>：${fmtT(p.hand)} に受け取り（${fmtDelay(p.delay)}）</div>
      <div class="sub">ほかの案：${alt.map((x) => `${esc(planTitle(x))}（${fmtDelay(x.delay)}）`).join("／")}</div>
      <h3><span class="ic ic-calendar-check-outline c-rail"></span>決めておくこと</h3>
      <ol>
        <li><b>切り替えの目安</b>：例）気象庁のキキクル（浸水害・洪水）で経路の近くが「警戒」になったら／JR貨物が運転の見合わせを発表したら <span class="fill">　</span></li>
        <li><b>代わりのトラックの手配先と台数</b>：${esc(shortName(p.X))} → ${esc(shortName(p.Y))}（${Math.round(p.road.km)}km）を 1 日 <span class="fill">　</span> 台。手配する会社 <span class="fill">　</span>${p.road.ferries.length ? `。フェリー（${p.road.ferries.map(([n]) => esc(n)).join("・")}）の予約` : ""}</li>
        <li><b>トラックの道</b>：緊急輸送道路・重要物流道路を ${Math.round(p.road.prio * 100)}% 通る道${p.road.kmNone >= 1 ? `（指定のない道が ${Math.round(p.road.kmNone)}km。通れないときの回り道 <span class="fill">　</span>）` : ""}</li>
        <li><b>降ろす駅で荷役できるか</b>：${esc(sName(p.X))}${p.kind === "A" ? `・${esc(sName(p.Y))}` : ""} の荷役・コンテナの置き場</li>
        <li><b>着荷主に了解をとる遅れ</b>：${fmtDelay(p.delay)} まで（${fmtT(p.hand)} 受け取り）</li>
        <li><b>増える費用の分け方</b>：国の標準約款では、天災による遅れは通運事業者の責任にならない。前もって決めておく</li>
        <li><b>知らせの流れ</b>：JR貨物 → 通運事業者 → 荷主 → 着荷主。誰が・何で・何時までに知らせるか</li>
      </ol>
    </div>
    <div class="row-btn">
      <button id="print"><span class="ic ic-printer"></span>印刷</button>
      <button id="copy"><span class="ic ic-content-copy"></span>文字をコピー</button>
    </div>
    <p class="note">国の検討会（今後の鉄道物流の在り方に関する検討会 中間とりまとめ）は、輸送障害が起きる前に JR貨物・荷主・利用運送事業者・関係団体が協議しておくことを「あるべき姿」としています。</p>`;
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
    map.addLayer({ id: `dosha-${i}`, type: "raster", source: `dosha-${i}`, paint: { "raster-opacity": 0.7 }, layout: { visibility: $("ly-dosha").checked ? "visible" : "none" } });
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

function layerToggles() {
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
  if (S.geo && S.step === 1) rows.push(`<div>線路の上<br><span class="ln" style="background:${FCOL[3]}"></span>浸水 3m 以上 <span class="ln" style="background:${FCOL[2]}"></span>0.5〜3m <span class="ln" style="background:${FCOL[4]}"></span>土砂</div>`);
  // 面の色。スマホでは 1 行ずつ（凡例が地図を隠さないように）
  const sw = (list) => list.map(([c]) => `<i style="background:#${c}"></i>`).join("");
  if ($("ly-flood").checked) rows.push(narrow
    ? `<div class="sw1">浸水想定 ${sw(FLOOD_SW)} 0.5m 未満→20m 以上</div>`
    : `<p class="sub">面の色: 洪水浸水想定区域（想定最大規模）の深さ</p><div class="sw">${FLOOD_SW.map(([c, t]) => `<span><i style="background:#${c}"></i>${t}</span>`).join("")}</div>`);
  if ($("ly-dosha").checked) rows.push(narrow
    ? `<div class="sw1">土砂 ${sw(DOSHA_SW.slice(0, 3))} 警戒区域 ${sw(DOSHA_SW.slice(3))} 特別警戒</div>`
    : `<p class="sub">面の色: 土砂災害警戒区域</p><div class="sw">${DOSHA_SW.map(([c, t]) => `<span><i style="background:#${c}"></i>${t}</span>`).join("")}</div>`);
  if ($("ly-risk").checked) rows.push(`<p class="sub">面の色: キキクル（黄 注意・赤 警戒・紫 危険・黒 災害切迫）</p>`);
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
