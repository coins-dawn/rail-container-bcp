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
  rejoinMax: 250,      // 止まる区間の先、列車に戻す駅を探す範囲（km）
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

// ------------------------------------------------------------------ 天気と、止まる見込みの区間
// 天気（左のペインで選ぶ）。0 晴れの日・1 通常の雨の日・2 年に数回の大雨の日
const RAIN = [
  { name: "晴れの日", short: "晴れ", ic: "weather-sunny" },
  { name: "通常の雨の日", short: "雨", ic: "weather-rainy" },
  { name: "年に数回の大雨の日", short: "大雨", ic: "weather-pouring" },
];
// 区間（駅と駅のあいだ）が止まる見込みになる、いちばん弱い天気（このサービスの仮定。about.html に同じ値を書く）
//   通常の雨から: 土砂災害警戒区域を 10km 以上通る（崖崩れ・土石流のおそれが続く）
//   大雨から: 3m 以上の浸水想定と土砂災害警戒区域を、合わせて 20km 以上通る
//   どちらでもない区間は、大雨でも止まらない見込みとする
const STOP_RULE = { rainDosha: 10, heavySum: 20 };
function stopLevel(g) {
  if (g.kd >= STOP_RULE.rainDosha) return 1;
  if (g.km3 + g.kd >= STOP_RULE.heavySum) return 2;
  return 0;
}
function stopsIn(level, rain) { return level > 0 && rain >= level; }

// 区間の中のある位置に、列車が何時ごろいるか（発と着の時刻で按分）
function timeOnLeg(leg, km) {
  if (leg.dep == null || leg.arr == null) return leg.dep ?? leg.arr ?? null;
  return leg.dep + (leg.arr - leg.dep) * (km / (leg.shape.len || 1));
}

// 経路の線路の近くにある駅を、経路の順に（off = 発からの km）
function routeStations(trip, geo) {
  const out = [];
  geo.legs.forEach((l, li) => {
    if (l.tr === "0") return;
    for (const [c, km] of l.shape.near) {
      if (!DATA.byCode[c] || DATA.byCode[c].k !== "station") continue;
      if (out.length && out[out.length - 1].c === c) continue;
      out.push({ c, off: l.off + km, leg: li, km });
    }
  });
  const o = trip.L[0][0], d = trip.L[trip.L.length - 1][2];
  if (!out.length || out[0].c !== o) out.unshift({ c: o, off: 0, leg: 0, km: 0 });
  if (out[out.length - 1].c !== d) out.push({ c: d, off: geo.len, leg: geo.legs.length - 1, km: geo.legs[geo.legs.length - 1].shape.len });
  return out;
}
function stationTime(trip, geo, s) { return s.off <= 0 ? trip.o : timeOnLeg(geo.legs[s.leg], s.km) ?? trip.o; }

// 道路の距離・所要時間だけ（形のファイルは取りに行かない）
async function roadTime(a, b) {
  if (a === b) return { km: 0, min: 0, seq: [0], ferries: [] };
  let r = (await truckFrom(a))[b], rev = false;
  if (!r) { r = (await truckFrom(b))[a]; rev = true; }
  if (!r) return null;
  const [km, min, seq, ferries] = r;
  return { km, min, seq: seq ? (rev ? seq.slice().reverse() : seq) : [min], ferries: ferries ? (rev ? ferries.slice().reverse() : ferries) : [] };
}

// 列車の経路が、止まる見込みの地点のどれかの近く（2km 以内）を通るか
const passCache = new WeakMap();
function passesAny(trip, pts) {
  if (!pts.length) return false;
  const key = pts.map((p) => p.join(",")).join(";");
  let m = passCache.get(trip);
  if (!m) passCache.set(trip, m = new Map());
  if (m.has(key)) return m.get(key);
  let hit = false;
  for (const [a, , b] of trip.L) {
    const s = legShape(a, b);
    for (let i = 0; i < s.pts.length && !hit; i++) {
      const q = s.pts[i];
      const mid = i > 0 ? [(q[0] + s.pts[i - 1][0]) / 2, (q[1] + s.pts[i - 1][1]) / 2] : q;  // 間引いた点のあいだも見る
      hit = pts.some((p) => hav(q, p) < 2 || hav(mid, p) < 2);
    }
    if (hit) break;
  }
  m.set(key, hit);
  return hit;
}
// Y を after より後に出て T に着く列車のうち、止まる見込みの地点を通らず、いちばん早く着くもの
async function bestRail(Y, T, after, pts) {
  let best = null;
  for (const r of (await routesFrom(Y))[T] || []) {
    if (passesAny(r, pts)) continue;
    const o = alignMod(((r.o % 1440) + 1440) % 1440, after);
    const h = o + (r.h - r.o);
    if (!best || h < best.h) best = { trip: r, o, h };
  }
  return best;
}

// 止まる見込みの区間だけをトラックで運び、そのあいだは列車に戻す運び方のうち、いちばん早く届くもの。
// 同じ時刻に届くなら、トラックで走る距離の短いもの（同じ列車に間に合うなら、なるべく止まる区間の近くまで列車で行く）。
// 経路の近くの駅を点に、「列車」「トラック」を交互に乗り継ぐ。どちらも経路の先へ進むだけなので、駅の順に
// （着く時刻, トラックの km）の組で負けない候補だけを残していけば足りる
//   はじめ: 予定の列車で、最初の止まる区間の手前の駅まで
//   トラック: 止まる区間をまるごと越える駅どうし（届け先の駅まで行くのは B なので含めない）。越えた先 rejoinMax km まで
//   列車: 止まる見込みの地点を通らない列車（時刻表のコンテナの経路）
async function railTruckPlan(trip, geo, ST, stops, pts) {
  const origin = trip.L[0][0], n = ST.length, di = n - 1;  // di: 届け先の駅（routeStations が最後に置く）
  const covers = (i, j) => {
    const x = ST[i].off, y = ST[j].off;
    let last = -1;
    for (const s of stops) {
      if (!(s.bOff > x + 0.3 && s.aOff < y - 0.3)) continue;
      if (s.aOff < x - 0.3 || s.bOff > y + 0.3) return false;  // 止まる区間の途中で乗り換えない
      last = Math.max(last, s.bOff);
    }
    return last >= 0 && y - last <= ASSUME.rejoinMax;
  };
  const L = { rail: ST.map(() => []), truck: ST.map(() => []) };
  const add = (list, lab) => {
    if (list.some((x) => x.t <= lab.t && x.km <= lab.km)) return;
    for (let k = list.length - 1; k >= 0; k--) if (lab.t <= list[k].t && lab.km <= list[k].km) list.splice(k, 1);
    list.push(lab);
  };
  ST.forEach((s, i) => { if (s.off <= stops[0].aOff + 0.3) add(L.rail[i], { t: stationTime(trip, geo, s), km: 0, at: i, orig: true }); });
  for (let i = 0; i < di; i++) {
    for (const lab of L.rail[i]) {
      for (let j = i + 1; j < di; j++) {
        if (!covers(i, j)) continue;
        const road = await roadTime(ST[i].c, ST[j].c);
        if (!road) continue;
        const drive = truckDrive(lab.t + ASSUME.transship, road);
        add(L.truck[j], { t: drive.arr, km: lab.km + road.km, at: j, prev: lab, hop: { type: "truck", from: ST[i].c, to: ST[j].c, road, drive } });
      }
    }
    for (const lab of L.truck[i]) {
      for (let j = i + 1; j <= di; j++) {
        const r = await bestRail(ST[i].c, ST[j].c, lab.t + ASSUME.transship, pts);
        if (r) add(L.rail[j], { t: r.h, km: lab.km, at: j, prev: lab, hop: { type: "rail", trip: r.trip, from: ST[i].c, to: ST[j].c, dep: r.o, arr: r.h } });
      }
    }
  }
  const fin = L.rail[di].filter((x) => !x.orig);
  if (!fin.length) return null;
  const best = fin.reduce((a, b) => (b.t < a.t || (b.t === a.t && b.km < a.km) ? b : a));
  const hops = [];
  let lab = best;
  for (; !lab.orig; lab = lab.prev) hops.unshift(lab.hop);
  if (ST[lab.at].off > 0.5) hops.unshift({ type: "rail", orig: true, from: origin, to: ST[lab.at].c, toOff: ST[lab.at].off, dep: trip.o, arr: lab.t });
  return { hops, hand: best.t };
}

// 止まる見込みの区間をすべて避ける 3 つの運び方。
// stops = [{ aOff, bOff（区間の両端の駅の、発からの km）, pt（区間の中でいちばん危ない地点） }]（経路の順）
// 運び方は「列車」「トラック」の区切り（hops）の並び
async function buildPlans(trip, geo, stops) {
  const origin = trip.L[0][0], dest = trip.L[trip.L.length - 1][2];
  const ST = routeStations(trip, geo), pts = stops.map((s) => s.pt);
  let X1 = ST[0];
  for (const x of ST) if (x.off <= stops[0].aOff + 0.3) X1 = x;
  const t1 = stationTime(trip, geo, X1);
  const firstRail = X1.off > 0.5 ? [{ type: "rail", orig: true, from: origin, to: X1.c, toOff: X1.off, dep: trip.o, arr: t1 }] : [];
  const truckHop = (from, to, road, dep) => ({ type: "truck", from, to, road, drive: truckDrive(dep, road) });
  const plans = [];

  // A: 止まる見込みの区間だけトラックで運び、そのあいだは列車に戻す
  const A = await railTruckPlan(trip, geo, ST, stops, pts);
  if (A) plans.push({ kind: "A", ...A });
  // B: 最初の止まる区間の手前の駅から、届け先の駅までトラックで
  {
    const road = await roadTime(X1.c, dest);
    if (road) { const tr = truckHop(X1.c, dest, road, t1 + ASSUME.transship); plans.push({ kind: "B", hops: firstRail.concat([tr]), hand: tr.drive.arr }); }
  }
  // C: 雨の予報が出た段階で、はじめからトラックに切り替える
  {
    const road = await roadTime(origin, dest);
    if (road) { const tr = truckHop(origin, dest, road, trip.o); plans.push({ kind: "C", hops: [tr], hand: tr.drive.arr }); }
  }

  // 地図に描く形（トラックの道は形のファイルを取りに行く）
  for (const p of plans) {
    for (const h of p.hops) if (h.type === "truck") h.road = await roadRoute(h.from, h.to) || h.road;
    p.trucks = p.hops.filter((h) => h.type === "truck");
    const km = p.trucks.reduce((x, h) => x + h.road.km, 0);
    p.truckKm = km;
    p.prio = km > 0 ? p.trucks.reduce((x, h) => x + (h.road.prio ?? 1) * h.road.km, 0) / km : 1;
    p.delay = p.hand - trip.h;
  }
  return { stops, plans };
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
