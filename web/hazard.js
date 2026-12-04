// 地図タイルの画素を読んで、道や線路の上の浸水想定・今の雨の危険度を数える（ブラウザの中で計算）
"use strict";

const FLOOD_TILE = "https://disaportaldata.gsi.go.jp/raster/01_flood_l2_shinsuishin_data/{z}/{x}/{y}.png";
// 凡例: https://disaportal.gsi.go.jp/hazardmap/copyright/img/shinsui_legend3.png
const FLOOD_COLORS = [
  [[255, 255, 179], 1], [[247, 245, 169], 1],
  [[248, 225, 166], 2], [[255, 216, 192], 2],
  [[255, 183, 183], 3], [[255, 145, 145], 3], [[242, 133, 201], 3], [[220, 122, 220], 3],
];
// 土砂災害警戒区域（土石流・急傾斜地の崩壊・地すべり）。黄・橙が警戒区域、赤が特別警戒区域
const DOSHA_TILES = ["05_dosekiryukeikaikuiki", "05_kyukeishakeikaikuiki", "05_jisuberikeikaikuiki"]
  .map((id) => `https://disaportaldata.gsi.go.jp/raster/${id}/{z}/{x}/{y}.png`);
const DOSHA_COLORS = [
  [[230, 200, 50], 1], [[250, 230, 0], 1], [[255, 153, 0], 1],
  [[165, 0, 33], 2], [[250, 40, 0], 2],
];
// 気象庁 キキクル の色（注意・警戒・危険・災害切迫）
const RISK_COLORS = [[[242, 231, 0], 2], [[255, 40, 0], 3], [[170, 0, 170], 4], [[12, 0, 12], 5]];

const tileCache = new Map();
function loadTile(url) {
  if (tileCache.has(url)) return tileCache.get(url);
  const p = new Promise((res) => {
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => {
      const c = document.createElement("canvas"); c.width = img.width; c.height = img.height;
      const ctx = c.getContext("2d", { willReadFrequently: true });
      ctx.drawImage(img, 0, 0);
      try { res({ w: img.width, d: ctx.getImageData(0, 0, img.width, img.height).data }); } catch (e) { res(null); }
    };
    img.onerror = () => res(null);
    img.src = url;
  });
  tileCache.set(url, p);
  return p;
}

function lonlatToTile(lon, lat, z) {
  const n = 2 ** z, x = (lon + 180) / 360 * n;
  const r = lat * Math.PI / 180;
  const y = (1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2 * n;
  return [Math.floor(x), Math.floor(y), (x % 1), (y % 1)];
}

function classify(rgb, table, tol) {
  let best = null, bd = 1e9;
  for (const [c, v] of table) {
    const d = Math.abs(c[0] - rgb[0]) + Math.abs(c[1] - rgb[1]) + Math.abs(c[2] - rgb[2]);
    if (d < bd) { bd = d; best = v; }
  }
  return bd <= tol ? best : null;
}

// pts=[lon,lat] の線の上を step km ごとに読み、段階ごとの長さ（km）を返す
async function sampleLine(pts, { url, z, table, tol, step, other, alpha = 1 }) {
  const samples = [];
  for (let i = 1; i < pts.length; i++) {
    const d = hav(pts[i - 1], pts[i]), n = Math.max(1, Math.ceil(d / step));
    for (let k = 0; k < n; k++) {
      const t = k / n;
      samples.push([pts[i - 1][0] + (pts[i][0] - pts[i - 1][0]) * t, pts[i - 1][1] + (pts[i][1] - pts[i - 1][1]) * t, d / n]);
    }
  }
  const byTile = new Map();
  for (const s of samples) {
    const [x, y, fx, fy] = lonlatToTile(s[0], s[1], z);
    const key = `${x}/${y}`;
    if (!byTile.has(key)) byTile.set(key, { x, y, list: [] });
    byTile.get(key).list.push([fx, fy, s[2], s[0], s[1]]);
  }
  const out = {}; const hits = [];
  const jobs = [...byTile.values()];
  const N = 6; let idx = 0;
  async function worker() {
    while (idx < jobs.length) {
      const j = jobs[idx++];
      const t = await loadTile(url.replace("{z}", z).replace("{x}", j.x).replace("{y}", j.y));
      if (!t) continue;
      for (const [fx, fy, len, lon, lat] of j.list) {
        const px = Math.min(t.w - 1, Math.floor(fx * t.w)), py = Math.min(t.w - 1, Math.floor(fy * t.w));
        const o = (py * t.w + px) * 4;
        if (t.d[o + 3] < alpha) continue;
        const v = classify([t.d[o], t.d[o + 1], t.d[o + 2]], table, tol) ?? other;
        if (v == null) continue;
        out[v] = (out[v] || 0) + len;
        hits.push([lon, lat, v, len]);
      }
    }
  }
  await Promise.all(Array.from({ length: N }, worker));
  return { km: out, hits };
}

function floodOnLine(pts) {
  return sampleLine(pts, { url: FLOOD_TILE, z: 12, table: FLOOD_COLORS, tol: 12, step: 0.1, other: null });
}
// 土砂災害警戒区域: 3 つの種類を読み、同じ地点はいちばん上の段階だけを数える（{1: 警戒区域 km, 2: 特別警戒区域 km}）
async function doshaOnLine(pts) {
  const rs = await Promise.all(DOSHA_TILES.map((url) => sampleLine(pts, { url, z: 12, table: DOSHA_COLORS, tol: 60, step: 0.1, other: 1, alpha: 128 })));
  const at = new Map();
  for (const r of rs) for (const [lon, lat, v, len] of r.hits) {
    const k = `${lon},${lat}`, o = at.get(k);
    if (!o || o[0] < v) at.set(k, [v, len]);
  }
  const km = {};
  for (const [v, len] of at.values()) km[v] = (km[v] || 0) + len;
  return { km };
}

// 気象庁 キキクル（浸水害・洪水）の最新の時刻
let riskTimes = null;
async function latestRisk() {
  if (riskTimes) return riskTimes;
  const list = await loadJSON("https://www.jma.go.jp/bosai/jmatile/data/risk/targetTimes.json");
  const t = list.find((x) => x.elements && x.elements.includes("inund") && x.elements.includes("flood"));
  riskTimes = t || null;
  return riskTimes;
}
function riskTileUrl(t, el) {
  return `https://www.jma.go.jp/bosai/jmatile/data/risk/${t.basetime}/${t.member}/${t.validtime}/surf/${el}/{z}/{x}/{y}.png`;
}
async function riskOnLine(pts) {
  const t = await latestRisk();
  if (!t) return null;
  const res = {};
  for (const el of ["inund", "flood"]) {
    res[el] = await sampleLine(pts, { url: riskTileUrl(t, el), z: 10, table: RISK_COLORS, tol: 60, step: 1.0, other: null });
  }
  return { time: t.validtime, res };
}
function jmaTimeLabel(s) { // UTC の yyyymmddhhmmss → 日本時間
  const d = new Date(Date.UTC(+s.slice(0, 4), +s.slice(4, 6) - 1, +s.slice(6, 8), +s.slice(8, 10), +s.slice(10, 12)));
  const j = new Date(d.getTime() + 9 * 3600e3);
  return `${j.getUTCMonth() + 1}月${j.getUTCDate()}日 ${String(j.getUTCHours()).padStart(2, "0")}:${String(j.getUTCMinutes()).padStart(2, "0")}`;
}
