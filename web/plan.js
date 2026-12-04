// 経路・止まったときの代わりの運び方・トラックの運転時間の計算（画面に依存しない部分）
"use strict";

const DATA = { stations: null, byCode: {}, segs: null, routes: {}, truck: {}, roadGeo: {} };

// 仮定（about.html に同じ値を書く）
const ASSUME = {
  truckFactor: 1.15,   // 道路の所要時間（乗用車）→ トラック
  driveBlock: 240,     // 4 時間運転したら
  driveBreak: 30,      //   30 分休む
  dayDrive: 540,       // 1 日の運転は 9 時間まで
  dayRest: 660,        //   そのあと 11 時間休む
  transship: 60,       // 駅でコンテナを積み替える時間（1 回）
  ferryWait: 60,       // フェリーの乗船手続き（1 回）。出航の時刻は考えない
};

function decodePolyline(s) {
  const pts = []; let i = 0, lat = 0, lon = 0;
  while (i < s.length) {
    for (const k of [0, 1]) {
      let b, shift = 0, r = 0;
      do { b = s.charCodeAt(i++) - 63; r |= (b & 31) << shift; shift += 5; } while (b >= 32);
      const d = (r & 1) ? ~(r >> 1) : (r >> 1);
      if (k === 0) lat += d; else lon += d;
    }
    pts.push([lon / 1e5, lat / 1e5]);
  }
  return pts;
}

function hav(a, b) { // [lon, lat]
  const R = 6371, r = Math.PI / 180;
  const dLa = (b[1] - a[1]) * r, dLo = (b[0] - a[0]) * r;
  const x = Math.sin(dLa / 2) ** 2 + Math.cos(a[1] * r) * Math.cos(b[1] * r) * Math.sin(dLo / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(Math.min(1, x)));
}

function cumKm(pts) { const c = [0]; for (let i = 1; i < pts.length; i++) c.push(c[i - 1] + hav(pts[i - 1], pts[i])); return c; }

function pointAt(pts, cum, km) {
  if (km <= 0) return pts[0];
  for (let i = 1; i < pts.length; i++) {
    if (cum[i] >= km) {
      const t = (km - cum[i - 1]) / ((cum[i] - cum[i - 1]) || 1);
      return [pts[i - 1][0] + (pts[i][0] - pts[i - 1][0]) * t, pts[i - 1][1] + (pts[i][1] - pts[i - 1][1]) * t];
    }
  }
  return pts[pts.length - 1];
}

function slice(pts, cum, a, b) {
  const out = [pointAt(pts, cum, a)];
  for (let i = 0; i < pts.length; i++) if (cum[i] > a && cum[i] < b) out.push(pts[i]);
  out.push(pointAt(pts, cum, b));
  return out;
}

// 区間の形（向きつき）。データは「小さい駅コード → 大きい駅コード」の向きで持っている
function legShape(a, b) {
  const key = a < b ? `${a}-${b}` : `${b}-${a}`;
  const s = DATA.segs[key];
  if (!s) {
    const A = DATA.byCode[a], B = DATA.byCode[b];
    const pts = [[A.lon, A.lat], [B.lon, B.lat]];
    const len = hav(pts[0], pts[1]);
    return { pts, cum: [0, len], len, near: [[a, 0], [b, len]], fl: [], ds: [], truck: true };
  }
  if (!s._pts) { s._pts = decodePolyline(s.p); s._cum = cumKm(s._pts); }
  // 形を間引いたぶん長さが少し縮むので、データの長さ（間引く前）に合わせて伸ばす
  const scale = s.len / (s._cum[s._cum.length - 1] || 1);
  let pts = s._pts, cum = s._cum.map((c) => c * scale), near = s.near, fl = s.fl || [], ds = s.ds || [];
  if (a > b) {
    pts = pts.slice().reverse();
    cum = cum.map((c) => s.len - c).reverse();
    near = near.map(([c, k]) => [c, s.len - k]).reverse();
    fl = fl.map(([x, y, c]) => [s.len - y, s.len - x, c]).reverse();
    ds = ds.map(([x, y, c]) => [s.len - y, s.len - x, c]).reverse();
  }
  return { pts, cum, len: s.len, near, fl, ds, truck: !!s.truck };
}

async function loadJSON(url) { const r = await fetch(url); if (!r.ok) throw new Error(url); return r.json(); }

async function loadBase() {
  const [st, sg, fl, ds] = await Promise.all([loadJSON("data/stations.json"), loadJSON("data/segments.json"),
    loadJSON("data/flood.json").catch(() => ({})), loadJSON("data/dosha.json").catch(() => ({}))]);
  DATA.stations = st; st.forEach((s) => DATA.byCode[s.c] = s); DATA.segs = sg;
  // 100m 単位の [前の終わりからの間, 長さ×2＋(段階−base)] の並び → [始め km, 終わり km, 段階]
  const unpack = (arr, base) => {
    const runs = []; let pos = 0;
    for (let i = 0; i < arr.length; i += 2) { const a = pos + arr[i], b = a + (arr[i + 1] >> 1); runs.push([a / 10, b / 10, (arr[i + 1] & 1) + base]); pos = b; }
    return runs;
  };
  // 浸水想定（段階 2: 0.5〜3m、3: 3m 以上）・土砂災害警戒区域（段階 1: 警戒区域、2: 特別警戒区域）
  for (const [k, arr] of Object.entries(fl)) if (sg[k]) sg[k].fl = unpack(arr, 2);
  for (const [k, arr] of Object.entries(ds)) if (sg[k]) sg[k].ds = unpack(arr, 1);
}

async function routesFrom(code) {
  if (!DATA.routes[code]) DATA.routes[code] = await loadJSON(`data/routes/${code}.json`).catch(() => ({}));
  return DATA.routes[code];
}

async function truckFrom(code) {
  if (!DATA.truck[code]) DATA.truck[code] = await loadJSON(`data/truck/${code}.json`).catch(() => ({}));
  return DATA.truck[code];
}

// 道路の経路（OSRM で前もって計算。フェリーを含む。緊急輸送道路・重要物流道路を選びやすくしてある）
// 形は組ごとのファイル { p: 形（道から 30m 以内に間引いた点）, r: [[点の番号, 段], ...] }。使う組の分だけ取りに行く
// 段 1〜3 = 緊急輸送道路・重要物流道路、0 = 指定のない道、9 = フェリー
function roadGeo(k) {
  if (!DATA.roadGeo[k]) {
    DATA.roadGeo[k] = loadJSON(`data/truck/geo/${k}.json`)
      .then((g) => ({ pts: decodePolyline(g.p), r: g.r }))
      .catch((e) => { delete DATA.roadGeo[k]; throw e; });
  }
  return DATA.roadGeo[k];
}
async function roadOf(r, k, rev) {
  const [km, min, seq, ferries] = r;
  const g = await roadGeo(k), n = g.pts.length;
  const pts = g.pts.slice();
  // 段の並び [始めの点, 終わりの点, 段]
  let runs = g.r.map(([i, t], j) => [i, j + 1 < g.r.length ? g.r[j + 1][0] : n - 1, t]);
  if (rev) { pts.reverse(); runs = runs.map(([a, b, t]) => [n - 1 - b, n - 1 - a, t]).reverse(); }
  return withTiers({ km, min, pts, runs, seq: seq ? (rev ? seq.slice().reverse() : seq) : [min], ferries: ferries ? (rev ? ferries.slice().reverse() : ferries) : [] });
}
function withTiers(road) {
  const cum = cumKm(road.pts), kmT = {};
  road.runs.forEach(([a, b, t]) => kmT[t] = (kmT[t] || 0) + cum[b] - cum[a]);
  const drive = Object.entries(kmT).filter(([t]) => t !== "9").reduce((x, [, v]) => x + v, 0);
  road.prio = drive > 0 ? ((kmT[1] || 0) + (kmT[2] || 0) + (kmT[3] || 0)) / drive : 1;  // 運転する道のうち、優先して開ける道の割合
  road.kmNone = kmT[0] || 0;
  return road;
}
async function roadRoute(a, b) {
  const A = DATA.byCode[a];
  if (a === b) return withTiers({ km: 0, min: 0, pts: [[A.lon, A.lat], [A.lon, A.lat]], runs: [[0, 1, 1]], seq: [0], ferries: [] });
  const t = await truckFrom(a);
  if (t[b]) return roadOf(t[b], `${a}-${b}`, false);
  const t2 = await truckFrom(b);
  if (t2[a]) return roadOf(t2[a], `${b}-${a}`, true);
  return null;
}

// 改善基準告示に沿った 1 人乗務の目安: 4 時間ごとに 30 分、1 日 9 時間まで運転したら 11 時間休む。
// フェリーに乗っている時間は休み（休息期間）として扱う: 連続運転はそこで切れ、11 時間以上なら 1 日の運転もそこで切れる
function truckDrive(t0, road) {
  let t = t0, day = 0, cont = 0, breaks = 0, rests = 0, total = 0, ferry = 0;
  road.seq.forEach((m, i) => {
    if (i % 2 === 1) { // フェリー
      const f = m + ASSUME.ferryWait;
      t += f; ferry += f; cont = 0;
      if (f >= ASSUME.dayRest) day = 0;
      return;
    }
    let drive = m * ASSUME.truckFactor;
    total += drive;
    while (drive > 1e-6) {
      if (day >= ASSUME.dayDrive) { t += ASSUME.dayRest; day = 0; cont = 0; rests++; }
      else if (cont >= ASSUME.driveBlock) { t += ASSUME.driveBreak; cont = 0; breaks++; }
      const step = Math.min(drive, ASSUME.driveBlock - cont, ASSUME.dayDrive - day);
      t += step; drive -= step; cont += step; day += step;
    }
  });
  return { arr: t, drive: total, breaks, rests, ferry };
}

function alignMod(mod, after) { let t = after - (((after % 1440) + 1440) % 1440) + mod; if (t < after) t += 1440; return t; }

// 経路の形を、区間ごとに組み立てる
function tripGeometry(trip) {
  const legs = trip.L.map(([a, tr, b, dep, arr]) => ({ a, tr, b, dep, arr, shape: legShape(a, b) }));
  let off = 0;
  legs.forEach((l) => { l.off = off; off += l.shape.len; });
  return { legs, len: off };
}

// 浸水想定（0.5m 以上）と土砂災害警戒区域の区間を、経路の順にまとめる（近い切れ目は 1 つにする）
// km: 0.5m 以上の浸水想定、km3: そのうち 3m 以上、kd: 土砂災害警戒区域（特別警戒区域を含む）
function hazardSections(geo) {
  const out = [];
  geo.legs.forEach((l, li) => {
    if (l.tr === "0") return;
    const iv = l.shape.fl.filter(([, , c]) => c >= 2).map(([x, y, c]) => [x, y, "f", c])
      .concat((l.shape.ds || []).map(([x, y, c]) => [x, y, "d", c])).sort((p, q) => p[0] - q[0]);
    let cur = null;
    for (const [x, y, k, c] of iv) {
      if (!cur || x - cur.to >= 1.0) { if (cur) out.push(cur); cur = { leg: li, from: x, to: y, max: 0, km: 0, km3: 0, kd: 0 }; }
      cur.to = Math.max(cur.to, y);
      if (k === "f") { cur.km += y - x; if (c >= 3) cur.km3 += y - x; cur.max = Math.max(cur.max, c); }
      else cur.kd += y - x;
    }
    if (cur) out.push(cur);
  });
  return out.filter((s) => s.km + s.kd >= 0.2);
}

function floodTotals(geo) {
  const t = { 1: 0, 2: 0, 3: 0 };
  geo.legs.forEach((l) => { if (l.tr !== "0") l.shape.fl.forEach(([x, y, c]) => t[c] += y - x); });
  return t;
}

// 区間の中のある位置に、列車が何時ごろいるか（発と着の時刻で按分）
function timeOnLeg(leg, km) {
  if (leg.dep == null || leg.arr == null) return leg.dep ?? leg.arr ?? null;
  return leg.dep + (leg.arr - leg.dep) * (km / (leg.shape.len || 1));
}

function nearestStations(leg, km) {
  const track = leg.shape.near.filter(([c]) => DATA.byCode[c] && DATA.byCode[c].k === "station");
  const before = track.filter(([, k]) => k < km - 0.3);
  const after = track.filter(([, k]) => k > km + 0.3);
  return { before: before.length ? before[before.length - 1] : [leg.a, 0], after };
}

// 列車の経路が、止まった地点の近く（2km 以内）を通るか
function passesCut(trip, cutPt) {
  for (const [a, , b] of trip.L) {
    const s = legShape(a, b);
    for (let i = 0; i < s.pts.length; i++) {
      if (hav(s.pts[i], cutPt) < 2) return true;
      if (i > 0) { // 間引いた点のあいだも見る
        const m = [(s.pts[i][0] + s.pts[i - 1][0]) / 2, (s.pts[i][1] + s.pts[i - 1][1]) / 2];
        if (hav(m, cutPt) < 2) return true;
      }
    }
  }
  return false;
}

// 止まったときの 3 つの運び方
async function buildPlans(trip, geo, cut) {
  const leg = geo.legs[cut.leg];
  const cutPt = pointAt(leg.shape.pts, leg.shape.cum, cut.km);
  const origin = trip.L[0][0], dest = trip.L[trip.L.length - 1][2];
  const normal = trip.h;
  const { before, after } = nearestStations(leg, cut.km);
  const X = before[0];
  const tX = timeOnLeg(leg, before[1]) ?? trip.o;
  const plans = [];

  // A: 区間だけトラックで代行して、先の駅から列車に戻る
  let A = null;
  for (const [Y, kY] of after) {
    if (kY - cut.km > 250) break;
    const road = await roadRoute(X, Y);
    if (!road) continue;
    const dr = truckDrive(tX + ASSUME.transship, road);
    const tY = dr.arr + ASSUME.transship;
    if (Y === dest) { A = { kind: "A", X, Y, road, drive: dr, tY, rail2: null, hand: tY + 30 }; break; }
    const rs = (await routesFrom(Y))[dest] || [];
    let best = null;
    for (const r of rs) {
      if (passesCut(r, cutPt)) continue;
      const o = alignMod(((r.o % 1440) + 1440) % 1440, tY);
      const h = o + (r.h - r.o);
      if (!best || h < best.hand) best = { trip: r, o, hand: h };
    }
    if (best) { A = { kind: "A", X, Y, road, drive: dr, tY, rail2: best.trip, o2: best.o, hand: best.hand }; break; }
  }
  if (A) plans.push(A);

  // B: 手前の駅から届け先の駅まで、トラックで
  {
    const road = await roadRoute(X, dest);
    if (road) plans.push({ kind: "B", X, Y: dest, road, drive: truckDrive(tX + ASSUME.transship, road), hand: 0 });
  }

  // C: 雨の予報が出た段階で、はじめからトラックに切り替える
  {
    const road = await roadRoute(origin, dest);
    if (road) plans.push({ kind: "C", X: origin, Y: dest, road, drive: truckDrive(trip.o, road), hand: 0 });
  }
  plans.forEach((p) => { if (p.kind !== "A") p.hand = p.drive.arr; p.delay = p.hand - normal; });
  return { cutPt, X, tX, plans };
}

// 表示用
function dayLabel(d) { return d === 0 ? "当日" : d === 1 ? "翌日" : d === 2 ? "翌々日" : `${d}日後`; }
function fmtHM(min) {
  const r = ((Math.round(min) % 1440) + 1440) % 1440;
  return String(Math.floor(r / 60)).padStart(2, "0") + ":" + String(r % 60).padStart(2, "0");
}
function fmtT(min) { return min == null ? "—" : `${dayLabel(Math.floor(Math.round(min) / 1440))} ${fmtHM(min)}`; }
function fmtDur(min) {
  const m = Math.max(0, Math.round(min)), d = Math.floor(m / 1440), h = Math.floor((m % 1440) / 60), mm = m % 60;
  const s = (d ? `${d}日` : "") + (h ? `${h}時間` : "") + (mm && !d ? `${mm}分` : "");
  return s || "0分";
}
function fmtDelay(min) { return Math.abs(min) < 1 ? "普段と同じ" : min < 0 ? `普段より ${fmtDur(-min)} 早い` : `普段より ${fmtDur(min)} 遅れ`; }
function sName(c) { return DATA.byCode[c] ? DATA.byCode[c].n : c; }
function shortName(c) { return sName(c).replace("貨物ターミナル", "タ").replace("オフレールステーション", "ORS"); }
