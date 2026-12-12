// 実際にあった日の雨（アメダスの 1 時間降水量をマス目にしたもの）を読み、列車が通る時刻の雨と、
// 区間の浸水・土砂の想定をあわせて、止まる見込みの区間を決める
"use strict";

// 雨のシナリオ。base = 出発する日（列車の時刻の「当日」）。データは base の前の日から 5 日ぶん
const SCEN = [
  { key: "normal", name: "通常の雨", ic: "weather-rainy", when: "2023年4月14〜15日", base: "2023-04-14" },
  { key: "heavy", name: "年に数回の豪雨", ic: "weather-pouring", when: "2023年6月30日〜7月1日", base: "2023-06-30" },
];

// 区間（駅と駅のあいだ）の想定の大きさごとに、止まる見込みになる雨。このサービスの仮定。about.html に同じ値を書く
//   thr: 1 時間の雨（mm）、acc: その時刻までの 24 時間の雨（mm）。どちらかを超えたら止まる見込み
//   A 土砂災害警戒区域を 10km 以上通る → 20mm（強い雨）・100mm
//   B 3m 以上の浸水想定と土砂災害警戒区域を合わせて 20km 以上通る → 30mm（激しい雨）・150mm
//   C それ以外の、浸水・土砂の想定のある区間 → 50mm（非常に激しい雨）・200mm
// 1 時間の雨は、列車がその区間を通る 1 時間前から通り終わるまでに、区間の浸水・土砂の想定のある所に降った雨のいちばん強い値で見る
// 24 時間の雨は、列車がその区間を通るあいだの、同じ所の 24 時間雨量のいちばん大きい値で見る
const RISK = { A: { thr: 20, acc: 100 }, B: { thr: 30, acc: 150 }, C: { thr: 50, acc: 200 } };
function riskClass(g) { return g.kd >= 10 ? "A" : g.km3 + g.kd >= 20 ? "B" : "C"; }

// 気象庁の雨の色（1 時間の雨量）
const RAIN_COLORS = [[80, [180, 0, 104]], [50, [255, 40, 0]], [30, [255, 153, 0]], [20, [250, 245, 0]], [10, [0, 65, 255]], [5, [33, 140, 255]], [1, [160, 210, 255]]];
function rainColor(mm) { for (const [v, c] of RAIN_COLORS) if (mm >= v) return c; return null; }
function rainCss(mm) { const c = rainColor(mm); return c ? `rgb(${c.join(",")})` : null; }
// 24 時間雨量の色（気象庁の降水量の色にならい、止まる見込みの基準 100・150・200mm を色の境目にする）
const ACC_COLORS = [[300, [180, 0, 104]], [200, [255, 40, 0]], [150, [255, 153, 0]], [100, [250, 245, 0]], [50, [0, 65, 255]], [30, [33, 140, 255]], [10, [160, 210, 255]]];
function accColor(mm) { for (const [v, c] of ACC_COLORS) if (mm >= v) return c; return null; }
function accCss(mm) { const c = accColor(mm); return c ? `rgb(${c.join(",")})` : null; }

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
// 列車の時刻（当日 0 時からの分）を含む 1 時間が、データの何時間目か
function hourIdx(R, tMin) { return R.off + Math.floor((tMin + RAIN_SHIFT) / 60); }
// 位置のマス目（画像の外は -1）
function cellIdx(R, lon, lat) {
  const m = R.meta;
  const i = Math.floor((lon - m.lon0) / (m.lon1 - m.lon0) * m.w);
  const j = Math.floor((mercY(m.lat1) - mercY(lat)) / (mercY(m.lat1) - mercY(m.lat0)) * m.h);
  return i < 0 || i >= m.w || j < 0 || j >= m.h ? -1 : j * m.w + i;
}
// データの h 時間目の、マス目 k の 1 時間の雨（mm）
function hourVal(R, h, k) {
  const m = R.meta;
  if (h < 0 || h >= m.hours || k < 0) return 0;
  const hh = h % 24, r = Math.floor(hh / m.cols), c = hh % m.cols, j = Math.floor(k / m.w), i = k - j * m.w;
  return R.days[Math.floor(h / 24)][(r * m.h + j) * R.sheetW + c * m.w + i] / m.scale;
}
// 列車の時刻を含む 1 時間の雨（mm）。データの外は 0
function rainAt(R, lon, lat, tMin) { return hourVal(R, hourIdx(R, tMin), cellIdx(R, lon, lat)); }
// その時刻までの 24 時間の雨（mm）。時刻を含む 1 時間と、その前の 23 時間の合計
const ACC_H = 24;
function accAt(R, lon, lat, tMin) {
  const h = hourIdx(R, tMin), k = cellIdx(R, lon, lat);
  let sum = 0;
  for (let x = h - ACC_H + 1; x <= h; x++) sum += hourVal(R, x, k);
  return sum;
}

// 地図に重ねる雨の画像。1 時間雨量（kind "hour"）と 24 時間雨量（"acc"）を、それぞれ canvas に描いて地図の canvas のソースにする
const RAIN_KIND = {
  hour: { colors: () => RAIN_COLORS, canvas: document.createElement("canvas"), shown: null },
  acc: { colors: () => ACC_COLORS, canvas: document.createElement("canvas"), shown: null },
};
const frameCache = new Map();
// 描いたら true（前と同じ時間なら false）
function drawRainFrame(R, scen, tMin, kind) {
  const K = RAIN_KIND[kind], m = R.meta, h = hourIdx(R, tMin), key = `${kind}:${scen}:${h}`;
  if (K.shown === key) return false;
  if (K.canvas.width !== m.w * UP || K.canvas.height !== m.h * UP) { K.canvas.width = m.w * UP; K.canvas.height = m.h * UP; }
  if (!frameCache.has(key)) {
    if (frameCache.size > 160) frameCache.delete(frameCache.keys().next().value);
    frameCache.set(key, kind === "acc" ? gridImage(R, blurGrid(accGrid(R, h), m.w, m.h), K.colors(), true) : gridImage(R, hourGrid(R, h), K.colors()));
  }
  K.canvas.getContext("2d").putImageData(frameCache.get(key), 0, 0);
  K.shown = key;
  return true;
}
function hourGrid(R, h, add) {
  const m = R.meta, g = add || new Float32Array(m.w * m.h);
  if (h < 0 || h >= m.hours) return g;
  const day = R.days[Math.floor(h / 24)], hh = h % 24, r = Math.floor(hh / m.cols), c = hh % m.cols;
  for (let j = 0; j < m.h; j++) {
    const row = (r * m.h + j) * R.sheetW + c * m.w, o = j * m.w;
    for (let i = 0; i < m.w; i++) g[o + i] += day[row + i] / m.scale;
  }
  return g;
}
function accGrid(R, h) {
  const g = new Float32Array(R.meta.w * R.meta.h);
  for (let x = h - ACC_H + 1; x <= h; x++) hourGrid(R, x, g);
  return g;
}
// 地図に描く 24 時間雨量は、マス目の角が目立たないように、近くのマス目と重みをつけて平均する
// （[1,4,6,4,1] を縦・横に 2 回。半径 2 マス＝10km ほど）。止まる見込みの判定と札の値には、ならす前の値を使う
function blurGrid(g, w, h, times = 2) {
  const K = [1, 4, 6, 4, 1], a = Float32Array.from(g), tmp = new Float32Array(g.length);
  const pass = (src, dst, dx, dy) => {
    for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) {
      let s = 0, ws = 0;
      for (let k = -2; k <= 2; k++) {
        const x = i + k * dx, y = j + k * dy;
        if (x < 0 || x >= w || y < 0 || y >= h) continue;
        s += src[y * w + x] * K[k + 2]; ws += K[k + 2];
      }
      dst[j * w + i] = s / ws;
    }
  };
  for (let n = 0; n < times; n++) { pass(a, tmp, 1, 0); pass(tmp, a, 0, 1); }
  return a;
}
// マス目を UP 倍に細かくして（あいだは近くの 4 マスから按分）から色を塗る。色の境目が階段にならないように。
// soft: いちばん薄い色の外側を、その半分の値から少しずつ透かしてぼかす
const UP = 3;
function gridImage(R, g, colors, soft = false) {
  const m = R.meta, W = m.w * UP, H = m.h * UP, img = new ImageData(W, H);
  const v = (i, j) => g[Math.min(m.h - 1, Math.max(0, j)) * m.w + Math.min(m.w - 1, Math.max(0, i))];
  const lo = colors[colors.length - 1][0];
  for (let J = 0; J < H; J++) for (let I = 0; I < W; I++) {
    const fx = (I + 0.5) / UP - 0.5, fy = (J + 0.5) / UP - 0.5, i = Math.floor(fx), j = Math.floor(fy), ax = fx - i, ay = fy - j;
    const val = (v(i, j) * (1 - ax) + v(i + 1, j) * ax) * (1 - ay) + (v(i, j + 1) * (1 - ax) + v(i + 1, j + 1) * ax) * ay;
    if (val < (soft ? lo / 2 : lo)) continue;
    let col = colors[colors.length - 1][1];
    for (const [t, c] of colors) if (val >= t) { col = c; break; }
    const o = (J * W + I) * 4;
    img.data[o] = col[0]; img.data[o + 1] = col[1]; img.data[o + 2] = col[2]; img.data[o + 3] = val >= lo ? 255 : Math.round(255 * (val - lo / 2) / (lo / 2));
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
    g.thr = RISK[g.cls].thr; g.accThr = RISK[g.cls].acc;
    g.tA = timeAtOff(trip, geo, g.aOff); g.tB = timeAtOff(trip, geo, g.bOff);
    const h0 = hourIdx(R, g.tA - 60), hA = hourIdx(R, g.tA), h1 = hourIdx(R, g.tB);
    let mx = 0, acc = 0;
    for (const [li, a, b] of g.runs) {
      const s = geo.legs[li].shape;
      for (let km = a; km <= b + 1e-6; km += 1) {
        const p = pointAt(s.pts, s.cum, Math.min(km, b)), k = cellIdx(R, p[0], p[1]);
        if (k < 0) continue;
        for (let h = h0; h <= h1; h++) mx = Math.max(mx, hourVal(R, h, k));
        // 24 時間雨量: 区間に入る時刻の値から、1 時間ずつ足し引きして出る時刻まで
        let sum = 0;
        for (let x = hA - ACC_H + 1; x <= hA; x++) sum += hourVal(R, x, k);
        acc = Math.max(acc, sum);
        for (let h = hA + 1; h <= h1; h++) { sum += hourVal(R, h, k) - hourVal(R, h - ACC_H, k); acc = Math.max(acc, sum); }
      }
    }
    g.rain = mx; g.acc = acc;
    g.byHour = mx >= g.thr; g.byAcc = acc >= g.accThr;
    g.stop = g.byHour || g.byAcc;
  }
}

// 列車が浴びる雨（出発から着くまで 10 分ごと）: [時刻, 1 時間雨量, 24 時間雨量]
function trainRainProfile(R, trip, geo, step = 10) {
  const out = [];
  for (let t = trip.o; t <= trip.h; t += step) { const p = trainAt(trip, geo, t); out.push([t, rainAt(R, p.pt[0], p.pt[1], t), accAt(R, p.pt[0], p.pt[1], t)]); }
  return out;
}

const WD = ["日", "月", "火", "水", "木", "金", "土"];
function scenDate(i, tMin) {
  const d = new Date(Date.parse(SCEN[i].base) + Math.round(tMin + RAIN_SHIFT) * 60e3);  // UTC として数える
  return `${d.getUTCMonth() + 1}/${d.getUTCDate()}(${WD[d.getUTCDay()]}) ${String(d.getUTCHours()).padStart(2, "0")}:${String(d.getUTCMinutes()).padStart(2, "0")}`;
}
