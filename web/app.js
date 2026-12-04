// 画面: 条件の入力・4 つの段階（普段 → 止まるかもしれない場所 → 止まったときの計画 → 事前協議のメモ）・地図
"use strict";

const S = { trip: null, geo: null, step: 0, sections: [], groups: [], top: [], cut: null, res: null, planSel: 0, risk: null, floodRoad: {} };
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const CLS = { 1: "0.5m 未満", 2: "0.5〜3m", 3: "3m 以上" };
const FCOL = { 1: "#e9c46a", 2: "#f4a261", 3: "#d62828" };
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
  const f = $("from").value;
  $("to").innerHTML = ""; $("trip").innerHTML = ""; $("go").disabled = true;
  if (!f) return;
  const r = await routesFrom(f);
  const dests = Object.keys(r).sort((a, b) => sName(a).localeCompare(sName(b), "ja"));
  $("to").innerHTML = `<option value="">選んでください（${dests.length} 駅）</option>` + dests.map((c) => `<option value="${c}">${esc(sName(c))}</option>`).join("");
}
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
  S.trip = trip; S.geo = tripGeometry(trip); S.cut = null; S.res = null; S.planSel = 0; S.risk = null; S.floodRoad = {}; S.truckFlood = null; S.normalTruck = null;
  S.sections = floodSections(S.geo, 2);
  S.groups = groupSections(S.sections);
  S.top = topGroups(S.groups, 5);
  if (cutAt) {
    const c = nearestOnRoute(cutAt);
    if (c) S.cut = c;
  }
  go(0);
  if (S.cut) { await computePlans(); renderStepper(); }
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
    if (g) { g.km += s.km; g.km3 += s.km3; g.max = Math.max(g.max, s.max); g.to = off + s.to; if (s.km > g.best) { g.best = s.km; g.cut = { leg: s.leg, km: (s.from + s.to) / 2 }; } }
    else out.push({ label, leg: s.leg, km: s.km, km3: s.km3, max: s.max, from: off + s.from, to: off + s.to, best: s.km, cut: { leg: s.leg, km: (s.from + s.to) / 2 } });
  }
  return out;
}
function topGroups(groups, n) {
  // 深い浸水（3m 以上）の想定が長い順。同じなら 0.5m 以上の長さの順
  return groups.map((g, i) => i).sort((x, y) => (groups[y].km3 - groups[x].km3) || (groups[y].km - groups[x].km)).slice(0, n);
}
function renderRisk() {
  show("v-risk");
  const groups = S.groups, top = S.top;
  const riskHtml = riskSummary();
  const rest = groups.length - top.length;
  $("v-risk").innerHTML = `
    <h2><span class="ic ic-map-marker-alert-outline c-f3"></span>止まるかもしれない場所</h2>
    <p class="sub">いちばん大きな雨（想定最大規模）で川があふれたとき、浸水が想定される区間です。備えを考える場所の候補として見てください。運休の見込みではありません。</p>
    <div class="box"><span class="ic ic-weather-pouring c-rail"></span> <b>今の雨</b>
      <div id="risk-now">${riskHtml}</div></div>
    ${groups.length ? `<p class="sub"><b>深い浸水（3m 以上）の想定が長い順に、駅と駅のあいだを ${top.length} つ</b>出しています。「ここで止まったら」を 1 つ選んでください。</p>` : ""}
    <div id="sec-list">${groups.length ? top.map((i, r) => { const g = groups[i]; return `
      <button class="sec ${S.cut && S.cut.grp === i ? "sel" : ""}" data-i="${i}">
        <div class="ttl"><span class="rank f${g.km3 >= 0.5 ? 3 : 2}">${r + 1}</span>${esc(g.label)}</div>
        <span class="chip f${g.km3 >= 0.5 ? 3 : 2}">${g.km3 >= 0.5 ? `3m 以上 ${g.km3.toFixed(1)}km` : "0.5〜3m"}</span> 0.5m 以上の想定が ${g.km.toFixed(1)}km
        <div class="d sub">発から ${Math.round(g.from)}〜${Math.round(g.to)}km</div>
      </button>`; }).join("") : `<p class="note">この経路の線路には、0.5m 以上の浸水が想定される区間は見つかりませんでした。地図の線を押すと、任意の場所で止めて計画を作れます。</p>`}</div>
    ${rest > 0 ? `<p class="note">ほかに浸水が想定される駅と駅のあいだが ${rest} あります（地図の色の付いた所）。地図の線を押すと、どこでも止めて計画を作れます。</p>` : ""}
    <p class="note">浸水想定は国土地理院 ハザードマップポータルの「洪水浸水想定区域（想定最大規模）」を線路の上で読んだもの（1 画素およそ 30m）。土砂災害・高潮・内水は入っていません。</p>`;
  $("v-risk").querySelectorAll(".sec").forEach((b) => b.onclick = () => pickGroup(+b.dataset.i));
}
async function pickGroup(i) {
  const g = S.groups[i];
  S.cut = { leg: g.cut.leg, km: g.cut.km, grp: i };
  await computePlans(); go(2);
}
function ferryTxt(road) {
  return road.ferries.length ? `（うちフェリー ${road.ferries.map(([n, k]) => `${esc(n)} ${Math.round(k)}km`).join("・")}）` : "";
}

function truckFloodHtml() {
  const f = S.truckFlood;
  if (!f) return `<span class="sub">調べています…</span>`;
  const t = S.normalTruck.road;
  return `（${Math.round(t.km)}km）<span class="chip f3">3m 以上</span> ${(f[3] || 0).toFixed(0)}km　<span class="chip f2">0.5〜3m</span> ${(f[2] || 0).toFixed(0)}km`;
}
async function checkTruckFlood() {
  if (S.truckFlood || !S.normalTruck) return;
  const r = await floodOnLine(S.normalTruck.road.pts);
  S.truckFlood = r.km;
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
  try {
    const pts = S.geo.legs.flatMap((l) => l.tr === "0" ? [] : l.shape.pts);
    S.risk = await riskOnLine(pts);
    if (!S.risk) S.risk = { err: true };
  } catch (e) { S.risk = { err: true }; }
  if ($("risk-now")) $("risk-now").innerHTML = riskSummary();
  drawMap();
}

// 止まったときの計画
async function computePlans() {
  S.res = await buildPlans(S.trip, S.geo, S.cut);
  S.planSel = 0;
  S.res.plans.forEach((p, i) => floodOnLine(p.road.pts).then((r) => { p.flood = r.km; if (S.step === 2) renderPlan(); }));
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
  if (!p.flood) return `<div class="risk-line">トラックの道の浸水想定を調べています…</div>`;
  const k = p.flood, k3 = k[3] || 0, k2 = k[2] || 0;
  if (k3 + k2 < 0.1) return `<div class="risk-line"><span class="chip ok">道</span> トラックの道に 0.5m 以上の浸水想定はほぼありません</div>`;
  return `<div class="risk-line"><span class="chip f${k3 > 0.1 ? 3 : 2}">道</span> トラックの道にも浸水想定 ${(k3 + k2).toFixed(1)}km（3m 以上 ${k3.toFixed(1)}km）</div>`;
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
async function pin(name, bg) {
  const w = 44, h = 56, img = await svgImg(name, "#fff", 24);
  const c = document.createElement("canvas"); c.width = w; c.height = h;
  const x = c.getContext("2d");
  x.beginPath(); x.moveTo(w / 2, h - 2); x.lineTo(w / 2 - 11, 34); x.lineTo(w / 2 + 11, 34); x.closePath();
  x.arc(w / 2, 21, 19, 0, Math.PI * 2);
  x.fillStyle = bg; x.fill(); x.lineWidth = 2.5; x.strokeStyle = "#fff"; x.stroke();
  x.beginPath(); x.arc(w / 2, 21, 16.5, 0, Math.PI * 2); x.fillStyle = bg; x.fill();
  x.drawImage(img, w / 2 - 12, 9, 24, 24);
  return x.getImageData(0, 0, w, h);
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
  map.addImage("pin-from", await pin("warehouse", "#0b7285"));
  map.addImage("pin-to", await pin("flag-checkered", "#343a40"));
  map.addImage("cut", await badge("alert-outline", "#fff", "#d62828", 36));
  map.addImage("swap", await badge("swap-horizontal", "#fff", "#e8590c", 30));

  map.addSource("flood-tiles", { type: "raster", tiles: [FLOOD_TILE], tileSize: 256, maxzoom: 17, attribution: "洪水浸水想定区域: ハザードマップポータルサイト" });
  map.addLayer({ id: "flood-tiles", type: "raster", source: "flood-tiles", paint: { "raster-opacity": 0.6 }, layout: { visibility: "none" } });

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
    paint: { "line-color": ["match", ["get", "c"], 3, FCOL[3], 2, FCOL[2], FCOL[1]], "line-width": ["match", ["get", "c"], 3, 9, 2, 8, 6] } });
  map.addLayer({ id: "plan-rail", type: "line", source: "plan-rail", layout: { "line-cap": "round" }, paint: { "line-color": "#0b7285", "line-width": 4.5 } });
  map.addLayer({ id: "plan-truck-case", type: "line", source: "plan-truck", layout: { "line-cap": "round" }, paint: { "line-color": "#fff", "line-width": 7 } });
  map.addLayer({ id: "plan-truck", type: "line", source: "plan-truck", layout: { "line-cap": "round" }, paint: { "line-color": "#e8590c", "line-width": 4, "line-dasharray": [2, 1.2] } });

  map.addSource("stations", { type: "geojson", data: fc(DATA.stations.map((s) => point([s.lon, s.lat], { n: shortName(s.c), k: s.k }))) });
  map.addLayer({ id: "stations", type: "circle", source: "stations",
    paint: { "circle-radius": ["interpolate", ["linear"], ["zoom"], 4, 2, 9, 5], "circle-color": ["case", ["==", ["get", "k"], "station"], "#0b7285", "#fff"], "circle-stroke-color": "#0b7285", "circle-stroke-width": 1.2 } });
  map.addLayer({ id: "stations-label", type: "symbol", source: "stations", minzoom: 7,
    layout: { "text-field": ["get", "n"], "text-font": FONT, "text-size": 11, "text-offset": [0, 1.1], "text-anchor": "top" }, paint: { "text-color": "#095c6b", "text-halo-color": "#fff", "text-halo-width": 1.5 } });

  map.addLayer({ id: "marks", type: "symbol", source: "marks",
    layout: { "icon-image": ["get", "icon"], "icon-anchor": ["case", ["in", "pin", ["get", "icon"]], "bottom", "center"], "icon-allow-overlap": true, "text-field": ["get", "label"], "text-font": FONT, "text-size": 12, "text-offset": [0, 0.9], "text-anchor": "top", "text-optional": true },
    paint: { "text-color": "#1f2933", "text-halo-color": "#fff", "text-halo-width": 2 } });

  // 止まるかもしれない場所の順位（上位 5 つ）
  map.addLayer({ id: "ranks", type: "circle", source: "ranks",
    paint: { "circle-radius": 11, "circle-color": ["match", ["get", "c"], 3, FCOL[3], FCOL[2]], "circle-stroke-color": "#fff", "circle-stroke-width": 2 } });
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
    S.cut = c; await computePlans(); go(2);
  });
  map.on("mouseenter", "route", () => { if (S.geo && S.step <= 2) map.getCanvas().style.cursor = "pointer"; });
  map.on("mouseleave", "route", () => map.getCanvas().style.cursor = "");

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
  if (!map || !map.getSource("route") || !S.geo) return;
  const t = S.trip, R = [], F = [], M = [], PR = [], PT = [], RK = [];
  const o = t.L[0][0], d = t.L[t.L.length - 1][2];
  const planMode = S.step >= 2 && S.res;
  S.geo.legs.forEach((l) => R.push(line(l.shape.pts, { truck: l.tr === "0" ? 1 : 0, dim: planMode ? 1 : 0 })));
  if (S.step === 1) {
    S.geo.legs.forEach((l) => { if (l.tr !== "0") for (const [x, y, c] of l.shape.fl) if (c >= 2) F.push(line(slice(l.shape.pts, l.shape.cum, x, y), { c })); });
    S.top.forEach((i, r) => {
      const g = S.groups[i], l = S.geo.legs[g.cut.leg];
      RK.push(point(pointAt(l.shape.pts, l.shape.cum, g.cut.km), { r: r + 1, i, c: g.km3 >= 0.5 ? 3 : 2 }));
    });
  }
  M.push(point([DATA.byCode[o].lon, DATA.byCode[o].lat], { icon: "pin-from", label: shortName(o) }));
  M.push(point([DATA.byCode[d].lon, DATA.byCode[d].lat], { icon: "pin-to", label: shortName(d) }));
  if (S.cut) {
    const l = S.geo.legs[S.cut.leg];
    M.push(point(pointAt(l.shape.pts, l.shape.cum, S.cut.km), { icon: "cut", label: "ここで止まったら" }));
  }
  if (planMode) {
    const p = S.res.plans[S.planSel];
    PT.push(line(p.road.pts));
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
  map.getSource("route").setData(fc(R));
  map.getSource("route-flood").setData(fc(F));
  map.getSource("plan-rail").setData(fc(PR));
  map.getSource("plan-truck").setData(fc(PT));
  map.getSource("marks").setData(fc(M));
  map.getSource("ranks").setData(fc(RK.reverse()));
}

function legend() {
  const el = $("legend");
  if (!S.geo) { el.innerHTML = ""; return; }
  const rows = [];
  if (S.step >= 2 && S.res) {
    rows.push(`<div><span class="ln" style="background:#0b7285"></span>列車</div>`);
    rows.push(`<div><span class="ln dash"></span>代わりのトラック</div>`);
    rows.push(`<div><span class="ln" style="background:#0b7285;opacity:.35"></span>普段の経路</div>`);
  } else {
    rows.push(`<div><span class="ln" style="background:#0b7285"></span>コンテナ列車の経路</div>`);
    if (S.trip.L.some((l) => l[1] === "0")) rows.push(`<div><span class="ln" style="background:#e8590c"></span>駅とのトラック便</div>`);
  }
  if (S.step === 1) rows.push(`<div>浸水想定（線路の上）<br><span class="ln" style="background:${FCOL[3]}"></span>3m 以上 <span class="ln" style="background:${FCOL[2]}"></span>0.5〜3m</div>`);
  if ($("ly-flood").checked) rows.push(`<p class="sub">面の色: 洪水浸水想定区域（想定最大規模）</p>`);
  if ($("ly-risk").checked) rows.push(`<p class="sub">面の色: キキクル（黄 注意・赤 警戒・紫 危険・黒 災害切迫）</p>`);
  el.innerHTML = rows.join("");
}

// ------------------------------------------------------------------ はじまり
async function useSample(i) {
  const s = SAMPLES[i];
  $("from").value = s.from; await optionsTo();
  $("to").value = s.to; await optionsTrip();
  const list = (await routesFrom(s.from))[s.to] || [];
  let k = 0;
  if (s.out) { const j = list.findIndex((r) => fmtHM(r.o) === s.out); if (j >= 0) k = j; }
  $("trip").value = String(k);
  await run(list[k], s.cutAt);
}

async function main() {
  await loadBase();
  optionsFrom();
  $("sample").innerHTML = `<option value="">選んでください</option>` + SAMPLES.map((s, i) => `<option value="${i}">サンプル${i + 1}: ${esc(s.label)}</option>`).join("");
  $("sample").onchange = (e) => e.target.value !== "" && useSample(+e.target.value);
  $("from").onchange = optionsTo;
  $("to").onchange = optionsTrip;
  $("go").onclick = async () => {
    const list = (await routesFrom($("from").value))[$("to").value] || [];
    const trip = list[+$("trip").value];
    if (trip) run(trip, null);
  };
  await initMap();
  const q = new URLSearchParams(location.search).get("sample");
  if (q !== null) { $("sample").value = q; useSample(+q); }
}
main();
