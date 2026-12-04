# rail-container-bcp

静的サイトの試作です。

## 動かし方

```bash
cd web
python3 -m http.server 8003
# → http://localhost:8003/
```

`web/data/` は git に入っているので、作り直さなくても動きます。

### データを作り直すとき

```bash
python3 scripts/build_rail.py --hazard   # → web/data/（stations・segments・flood・routes）
bash scripts/build_roads.sh              # OSRM を docker で localhost:5005 に立てる（緊急輸送道路・重要物流道路の突き合わせを含む）
python3 scripts/build_truck.py           # → web/data/truck/
python3 scripts/build_dosha.py           # → web/data/dosha.json
```

- 入力の時刻表は `../data-exploration/data/jrfreight/` に置いたもの（取得には公共交通オープンデータセンターのチャレンジ用トークンが要ります）。
- `build_roads.sh` は Geofabrik の地方別 OSM と、国土数値情報の N10（緊急輸送道路）・N12（重要物流道路）の GeoJSON（`../data-exploration/data/ksj/gj/`）を使います。

## 作り

- `web/index.html` / `web/app.js` / `web/plan.js` / `web/hazard.js` / `web/style.css`: 画面（MapLibre GL JS 4.7.1、地図は OpenFreeMap）
- `web/about.html`: 説明・出典
- `web/data/`: 加工済みのデータ
- `scripts/`: データを作るスクリプト
- `.github/workflows/pages.yml`: `main` への push で `web/` を GitHub Pages に出す

## データの出典とライセンス

いずれも加工して作成しています。

- JR貨物 コンテナ時刻表（2026年3月改正版）: 公共交通オープンデータセンター。提供: 日本貨物鉄道株式会社。**公共交通オープンデータチャレンジ限定ライセンス**。取得日 2026-12-03
- 洪水浸水想定区域（想定最大規模）・土砂災害警戒区域: ハザードマップポータルサイト（国土地理院）
- 「国土数値情報（緊急輸送道路データ）」（2024年度）・「国土数値情報（重要物流道路データ）」（2021年度）（国土交通省）を加工して作成。**非商用**
- キキクル（危険度分布）: 気象庁
- 道路・フェリー航路: © OpenStreetMap contributors（ODbL）。経路の計算に OSRM。`scripts/car-ferry.lua` は OSRM の car.lua（BSD 2-Clause License、© Project OSRM contributors）を変えたもの
- 地図: OpenFreeMap、© OpenMapTiles、© OpenStreetMap contributors
- アイコン: Material Design Icons（Apache License 2.0）
