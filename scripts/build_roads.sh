#!/bin/bash
# 全国の幹線道路とフェリーの OSRM を作り、localhost:5005 で立てる。
# OSM: repos/data-exploration/data/osm/<地方>-latest.osm.pbf（Geofabrik）
# - 幹線＝motorway・trunk・primary・secondary（と各 link）
# - フェリー航路（route=ferry）と、10km 以上の航路の両端のまわりの車道すべて（港の中の道で幹線とつなぐ）
# - プロファイルは car.lua のフェリーの速さだけを変えたもの（scripts/car-ferry.lua）
# - 道の重み: 緊急輸送道路・重要物流道路でない道ほど重くする（scripts/match_priority_roads.py・car-ferry.lua）
# グラフは /dev/shm/osrm-japan に置く（共有フォルダでは mmap で落ちる・ルートのディスクが狭いため）。
# 道の重みや OSM を変えて作り直すときは、先に /dev/shm/osrm-japan の japan.osrm* を消す。
set -euo pipefail
cd "$(dirname "$0")/.."
OSM=../data-exploration/data/osm
W=work/roads; mkdir -p "$W"
G=/dev/shm/osrm-japan; mkdir -p "$G"
REG="hokkaido tohoku kanto chubu kansai chugoku shikoku kyushu"
CAR=highway=motorway,motorway_link,trunk,trunk_link,primary,primary_link,secondary,secondary_link,tertiary,tertiary_link,unclassified,residential,service,living_street,road
for r in $REG; do
  [ -f "$W/$r.pbf" ] || osmium tags-filter -O -o "$W/$r.pbf" "$OSM/$r-latest.osm.pbf" \
    w/highway=motorway,motorway_link,trunk,trunk_link,primary,primary_link,secondary,secondary_link
  [ -f "$W/ferry-$r.pbf" ] || osmium tags-filter -O -o "$W/ferry-$r.pbf" "$OSM/$r-latest.osm.pbf" w/route=ferry
  echo "filtered $r $(du -h "$W/$r.pbf" | cut -f1)"
done
osmium merge -O -o "$W/ferry.pbf" "$W"/ferry-*.pbf
osmium export -O -f geojsonseq -o "$W/ferry.geojsonseq" "$W/ferry.pbf"
python3 scripts/ferry_boxes.py "$W/ferry.geojsonseq" "$W/ferry-boxes.geojson"
for r in $REG; do
  [ -f "$W/port-$r.pbf" ] || { osmium extract -O -s complete_ways -p "$W/ferry-boxes.geojson" -o "$W/port-all-$r.pbf" "$OSM/$r-latest.osm.pbf" \
    && osmium tags-filter -O -o "$W/port-$r.pbf" "$W/port-all-$r.pbf" "w/$CAR" && rm -f "$W/port-all-$r.pbf"; }
  echo "port $r $(du -h "$W/port-$r.pbf" | cut -f1)"
done
osmium merge -O -o "$G/japan.osm.pbf" "$W"/{hokkaido,tohoku,kanto,chubu,kansai,chugoku,shikoku,kyushu}.pbf "$W/ferry.pbf" "$W"/port-*.pbf
echo "merged $(du -h "$G/japan.osm.pbf" | cut -f1)"
# 災害時に優先して開ける道（緊急輸送道路・重要物流道路）を way に突き合わせる → work/roads/priority_ways.tsv
python3 scripts/match_priority_roads.py
IMG=osrm/osrm-backend:latest
P="-v $PWD/scripts/car-ferry.lua:/opt/car-ferry.lua:ro -v $PWD/work/roads/priority_ways.tsv:/opt/priority_ways.tsv:ro"
[ -f "$G/japan.osrm.ebg" ] || docker run --rm -v "$G":/data $P $IMG osrm-extract -p /opt/car-ferry.lua /data/japan.osm.pbf
[ -f "$G/japan.osrm.partition" ] || docker run --rm -v "$G":/data $IMG osrm-partition /data/japan.osrm
[ -f "$G/japan.osrm.cell_metrics" ] || docker run --rm -v "$G":/data $IMG osrm-customize /data/japan.osrm
rm -f "$G/japan.osm.pbf"
du -sh "$G"
docker rm -f osrm-japan >/dev/null 2>&1 || true
docker run -d --name osrm-japan -p 127.0.0.1:5005:5000 -v "$G":/data $IMG osrm-routed --algorithm mld --max-table-size 10000 /data/japan.osrm
echo "osrm-japan started on 127.0.0.1:5005"
