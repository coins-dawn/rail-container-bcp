// 実際にあった日の雨（アメダスの 1 時間降水量をマス目にしたもの）を読み、列車が通る時刻の雨と、
// 区間の浸水・土砂の想定をあわせて、止まる見込みの区間を決める
"use strict";

// 雨のシナリオ。base = 出発する日（列車の時刻の「当日」）。データは base の前の日から 5 日ぶん
const SCEN = [
  { key: "normal", name: "通常の雨", ic: "weather-rainy", when: "2023年4月14〜15日", base: "2023-04-14" },
  { key: "heavy", name: "年に数回の豪雨", ic: "weather-pouring", when: "2023年6月30日〜7月1日", base: "2023-06-30" },
];

// 区間（駅と駅のあいだ）の想定の大きさごとに、止まる見込みになる 1 時間の雨の強さ（mm）。このサービスの仮定。about.html に同じ値を書く
//   A 土砂災害警戒区域を 10km 以上通る → 20mm（強い雨）
//   B 3m 以上の浸水想定と土砂災害警戒区域を合わせて 20km 以上通る → 30mm（激しい雨）
//   C それ以外の、浸水・土砂の想定のある区間 → 50mm（非常に激しい雨）
// 列車がその区間を通る 1 時間前から通り終わるまでに、区間の浸水・土砂の想定のある所に降った雨のいちばん強い値で見る
const RISK = { A: { thr: 20, name: "土砂が多い" }, B: { thr: 30, name: "浸水・土砂が多い" }, C: { thr: 50, name: "想定あり" } };
function riskClass(g) { return g.kd >= 10 ? "A" : g.km3 + g.kd >= 20 ? "B" : "C"; }

// 気象庁の雨の色（1 時間の雨量）
const RAIN_COLORS = [[80, [180, 0, 104]], [50, [255, 40, 0]], [30, [255, 153, 0]], [20, [250, 245, 0]], [10, [0, 65, 255]], [5, [33, 140, 255]], [1, [160, 210, 255]]];
function rainColor(mm) { for (const [v, c] of RAIN_COLORS) if (mm >= v) return c; return null; }
function rainCss(mm) { const c = rainColor(mm); return c ? `rgb(${c.join(",")})` : null; }

const RAIN = {};  // シナリオの番号 → { meta, days: [Uint8Array], W（画像の幅） }
async function loadScenario(i) {
  if (RAIN[i]) return RAIN[i];
  const key = SCEN[i].key;
  RAIN[i] = (async () => {
    const meta = await loadJSON(`data/rain/${key}/meta.json`);
    const days = await Promise.all(Array.from({ length: Math.floor(meta.hours / 24) }, (_, d) => new Promise((res, rej) => {
      const img = new Image();
      img.onload = () => {
        const c = document.createElement("canvas"); c.width = img.width; c.height = img.height;
        const x = c.getContext("2d", { willReadFrequently: true }); x.drawImage(img, 0, 0);
        const px = x.getImageData(0, 0, img.width, img.height).data, out = new Uint8Array(img.width * img.height);
        for (let k = 0; k < out.length; k++) out[k] = px[k * 4];
        res(out);
      };
      img.onerror = rej;
      img.src = `data/rain/${key}/day${d}.png`;
    })));
    // 出発する日の 0 時が、データの何時間目か
    const off = Math.round((Date.parse(SCEN[i].base) - Date.parse(meta.start)) / 3600e3);
    return { meta, days, off, sheetW: meta.w * meta.cols };
  })();
  RAIN[i].catch(() => delete RAIN[i]);
  return RAIN[i];
}

const mercY = (lat) => Math.log(Math.tan(Math.PI / 4 + lat * Math.PI / 360));
// 夜中（0〜5 時）に出る列車は、シナリオの日の夜に出るものとして、列車の時刻を 1 日ずらして雨と合わせる
let RAIN_SHIFT = 0;
function setRainShift(trip) { RAIN_SHIFT = (((trip.o % 1440) + 1440) % 1440) < 300 ? 1440 : 0; }
// 列車の時刻（当日 0 時からの分）の、その時刻を含む 1 時間の雨（mm）。データの外は 0
function rainAt(R, lon, lat, tMin) {
  const m = R.meta, h = R.off + Math.floor((tMin + RAIN_SHIFT) / 60);
  if (h < 0 || h >= m.hours) return 0;
  const i = Math.floor((lon - m.lon0) / (m.lon1 - m.lon0) * m.w);
  const j = Math.floor((mercY(m.lat1) - mercY(lat)) / (mercY(m.lat1) - mercY(m.lat0)) * m.h);
  if (i < 0 || i >= m.w || j < 0 || j >= m.h) return 0;
  const day = Math.floor(h / 24), hh = h % 24, r = Math.floor(hh / m.cols), c = hh % m.cols;
  return R.days[day][(r * m.h + j) * R.sheetW + c * m.w + i] / m.scale;
}

// 地図に重ねる 1 時間ぶんの雨の画像（気象庁の色）。canvas に描いて、地図の canvas のソースにする
const frameCache = new Map();
const rainCanvas = document.createElement("canvas");
// 描いたら true（前と同じ時間なら false）
let rainShown = null;
function drawRainFrame(R, scen, tMin) {
  const m = R.meta, h = R.off + Math.floor((tMin + RAIN_SHIFT) / 60), key = `${scen}:${h}`;
  if (rainShown === key) return false;
  if (rainCanvas.width !== m.w * UP || rainCanvas.height !== m.h * UP) { rainCanvas.width = m.w * UP; rainCanvas.height = m.h * UP; }
  const x = rainCanvas.getContext("2d");
  if (!frameCache.has(key)) frameCache.set(key, rainImage(R, h));
  x.putImageData(frameCache.get(key), 0, 0);
  rainShown = key;
  return true;
}
// マス目を UP 倍に細かくして（あいだは近くの 4 マスから按分）から色を塗る。色の境目が階段にならないように
const UP = 3;
function rainImage(R, h) {
  const m = R.meta, W = m.w * UP, H = m.h * UP, img = new ImageData(W, H);
  if (h >= 0 && h < m.hours) {
    const day = R.days[Math.floor(h / 24)], hh = h % 24, r = Math.floor(hh / m.cols), cc = hh % m.cols;
    const v = (i, j) => day[(r * m.h + Math.min(m.h - 1, Math.max(0, j))) * R.sheetW + cc * m.w + Math.min(m.w - 1, Math.max(0, i))];
    for (let J = 0; J < H; J++) for (let I = 0; I < W; I++) {
      const fx = (I + 0.5) / UP - 0.5, fy = (J + 0.5) / UP - 0.5, i = Math.floor(fx), j = Math.floor(fy), ax = fx - i, ay = fy - j;
      const val = (v(i, j) * (1 - ax) + v(i + 1, j) * ax) * (1 - ay) + (v(i, j + 1) * (1 - ax) + v(i + 1, j + 1) * ax) * ay;
      const col = rainColor(val / m.scale);
      if (!col) continue;
      const o = (J * W + I) * 4;
      img.data[o] = col[0]; img.data[o + 1] = col[1]; img.data[o + 2] = col[2]; img.data[o + 3] = 255;
    }
  }
  return img;
}
function rainCoords(R) { const m = R.meta; return [[m.lon0, m.lat1], [m.lon1, m.lat1], [m.lon1, m.lat0], [m.lon0, m.lat0]]; }

// 予定の列車が、経路の発からの km（off）の所を通る時刻
function timeAtOff(trip, geo, off) {
  for (const l of geo.legs) {
    if (off <= l.off + l.shape.len + 1e-6) return timeOnLeg(l, Math.max(0, off - l.off)) ?? trip.o;
  }
  return trip.h;
}
// 時刻 t に、予定の列車がいる所（[lon, lat]、区間の番号、区間の中の km）
function trainAt(trip, geo, t) {
  const legs = geo.legs;
  for (let k = 0; k < legs.length; k++) {
    const l = legs[k], dep = l.dep ?? (k ? legs[k - 1].arr : trip.o) ?? trip.o, arr = l.arr ?? (legs[k + 1] ? legs[k + 1].dep : trip.h) ?? trip.h;
    if (t < dep) return { pt: pointAt(l.shape.pts, l.shape.cum, 0), leg: k, km: 0 };
    if (t <= arr) {
      const km = l.shape.len * Math.min(1, Math.max(0, (t - dep) / ((arr - dep) || 1)));
      return { pt: pointAt(l.shape.pts, l.shape.cum, km), leg: k, km };
    }
  }
  const l = legs[legs.length - 1];
  return { pt: l.shape.pts[l.shape.pts.length - 1], leg: legs.length - 1, km: l.shape.len };
}

// 区間ごとに、列車が通るころの雨と、止まる見込みかを決める
// g.runs = [[区間の番号, 始め km, 終わり km], ...]（浸水・土砂の想定のある所）
function judgeGroups(R, trip, geo, groups) {
  for (const g of groups) {
    g.cls = riskClass(g);
    g.thr = RISK[g.cls].thr;
    g.tA = timeAtOff(trip, geo, g.aOff); g.tB = timeAtOff(trip, geo, g.bOff);
    let mx = 0;
    const h0 = Math.floor((g.tA - 60) / 60), h1 = Math.floor(g.tB / 60);
    for (const [li, a, b] of g.runs) {
      const s = geo.legs[li].shape;
      for (let km = a; km <= b + 1e-6; km += 1) {
        const p = pointAt(s.pts, s.cum, Math.min(km, b));
        for (let h = h0; h <= h1; h++) mx = Math.max(mx, rainAt(R, p[0], p[1], h * 60));
      }
    }
    g.rain = mx;
    g.stop = mx >= g.thr;
  }
}

// 列車が浴びる雨（出発から着くまで 10 分ごと）
function trainRainProfile(R, trip, geo, step = 10) {
  const out = [];
  for (let t = trip.o; t <= trip.h; t += step) { const p = trainAt(trip, geo, t); out.push([t, rainAt(R, p.pt[0], p.pt[1], t)]); }
  return out;
}

const WD = ["日", "月", "火", "水", "木", "金", "土"];
function scenDate(i, tMin) {
  const d = new Date(Date.parse(SCEN[i].base) + Math.round(tMin + RAIN_SHIFT) * 60e3);  // UTC として数える
  return `${d.getUTCMonth() + 1}/${d.getUTCDate()}(${WD[d.getUTCDay()]}) ${String(d.getUTCHours()).padStart(2, "0")}:${String(d.getUTCMinutes()).padStart(2, "0")}`;
}
