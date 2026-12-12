# 気象庁「過去の気象データ検索」の都府県ページから、観測所（気象台・アメダス）の一覧を作る
#   python3 scripts/rain_stations.py <出力 dir>  → <出力 dir>/stations.json
import re, sys, json, time, urllib.request, pathlib
out = pathlib.Path(sys.argv[1])
precs = [11,12,13,14,15,16,17,18,19,20,21,22,23,24,31,32,33,34,35,36,40,41,42,43,44,45,46,48,49,50,51,52,53,54,55,56,57,60,61,62,63,64,65,66,67,68,69,71,72,73,74,81,82,83,84,85,86,87,88,91]
st = {}
for p in precs:
    f = out / f"p{p}.html"
    if not f.exists():
        req = urllib.request.Request(f"https://www.data.jma.go.jp/stats/etrn/select/prefecture.php?prec_no={p}&block_no=&year=&month=&day=&view=", headers={"User-Agent": "Mozilla/5.0"})
        f.write_bytes(urllib.request.urlopen(req, timeout=30).read())
        time.sleep(1.0)
    html = f.read_text(encoding="utf-8", errors="replace")
    for m in re.finditer(r"viewPoint\('([as])','(\d+)','([^']*)','([^']*)','(\d+)','([\d.]+)','(\d+)','([\d.]+)','([^']*)','(\d)','(\d)','(\d)','(\d)','(\d)','(\d)','(\d+)','(\d+)','(\d+)'", html):
        a, bk, name, kana, lad, lam, lod, lom, h, fpre = m.groups()[:10]
        ey, em, ed = m.groups()[15:18]
        sid = ("s" if a == "s" else "a") + bk
        st[sid] = {"id": sid, "prec": p, "block": bk, "name": name, "lat": round(int(lad) + float(lam) / 60, 4), "lon": round(int(lod) + float(lom) / 60, 4),
                   "pre": fpre == "1", "end": f"{ey}-{em}-{ed}"}
json.dump(list(st.values()), open(out / "stations.json", "w"), ensure_ascii=False)
active = [s for s in st.values() if s["pre"] and s["end"].startswith("9999")]
print("stations", len(st), "rain-active", len(active))
