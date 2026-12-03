#!/bin/bash
# 全国の幹線道路だけの OSRM（car）を作り、localhost:5005 で立てる。
# OSM: repos/data-exploration/data/osm/<地方>-latest.osm.pbf（Geofabrik）
# 幹線＝motorway・trunk・primary・secondary（と各 link）。トラックの代行ルートの目安用。
# グラフは /dev/shm/osrm-japan に置く（共有フォルダでは mmap で落ちる・ルートのディスクが狭いため）。
set -euo pipefail
cd "$(dirname "$0")/.."
OSM=../data-exploration/data/osm
W=work/roads; mkdir -p "$W"
G=/dev/shm/osrm-japan; mkdir -p "$G"
for r in hokkaido tohoku kanto chubu kansai chugoku shikoku kyushu; do
  [ -f "$W/$r.pbf" ] || osmium tags-filter -O -o "$W/$r.pbf" "$OSM/$r-latest.osm.pbf" \
    w/highway=motorway,motorway_link,trunk,trunk_link,primary,primary_link,secondary,secondary_link
  echo "filtered $r $(du -h "$W/$r.pbf" | cut -f1)"
done
[ -f "$G/japan.osm.pbf" ] || osmium merge -O -o "$G/japan.osm.pbf" "$W"/{hokkaido,tohoku,kanto,chubu,kansai,chugoku,shikoku,kyushu}.pbf
echo "merged $(du -h "$G/japan.osm.pbf" | cut -f1)"
IMG=osrm/osrm-backend:latest
[ -f "$G/japan.osrm.ebg" ] || docker run --rm -v "$G":/data $IMG osrm-extract -p /opt/car.lua /data/japan.osm.pbf
[ -f "$G/japan.osrm.partition" ] || docker run --rm -v "$G":/data $IMG osrm-partition /data/japan.osrm
[ -f "$G/japan.osrm.cell_metrics" ] || docker run --rm -v "$G":/data $IMG osrm-customize /data/japan.osrm
rm -f "$G/japan.osm.pbf"
du -sh "$G"
docker rm -f osrm-japan >/dev/null 2>&1 || true
docker run -d --name osrm-japan -p 127.0.0.1:5005:5000 -v "$G":/data $IMG osrm-routed --algorithm mld --max-table-size 10000 /data/japan.osrm
echo "osrm-japan started on 127.0.0.1:5005"
