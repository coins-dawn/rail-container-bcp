# 全国のアメダス（雨量を観る地点）の 1 時間降水量を、気象庁「過去の気象データ・ダウンロード」から取る
#   python3 scripts/fetch_rain.py <stations.json（rain_stations.py の出力）> <出力 dir> <名前> <開始 yyyy-mm-dd> <日数>
#   → <出力 dir>/rain_<名前>.json（build_rain.py に渡す）
import sys, json, csv, io, time, datetime, pathlib, urllib.request, urllib.parse, http.cookiejar
def session():
    cj = http.cookiejar.CookieJar()
    op = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(cj))
    op.addheaders = [("User-Agent", "Mozilla/5.0")]
    op.open("https://www.data.jma.go.jp/risk/obsdl/index.php", timeout=30).read()
    return op, None
def hourly_rain(op, sid, ids, y1, m1, d1, y2, m2, d2):
    data = {
        "stationNumList": json.dumps(ids), "aggrgPeriod": "9", "elementNumList": json.dumps([["101", ""]]),
        "interAnnualType": "1", "ymdList": json.dumps([str(y1), str(y2), str(m1), str(m2), str(d1), str(d2)]),
        "option": "[]", "downloadFlag": "true", "rmkFlag": "1", "disconnectFlag": "1", "youbiFlag": "0",
        "fukenFlag": "0", "kijiFlag": "0", "csvFlag": "1", "jikantaiFlag": "0",
        "jikantaiList": "[1,24]", "ymdLiteral": "1",
    }
    r = op.open("https://www.data.jma.go.jp/risk/obsdl/show/table", data=urllib.parse.urlencode(data).encode(), timeout=120)
    return r.read().decode("shift_jis", "replace")

stations = json.load(open(sys.argv[1], encoding="utf-8"))
out = pathlib.Path(sys.argv[2]); name = sys.argv[3]
d0 = datetime.date.fromisoformat(sys.argv[4]); days = int(sys.argv[5]); d1 = d0 + datetime.timedelta(days=days - 1)
def ended_before(s):
    y, m, d = map(int, s["end"].split("-"))
    return y != 9999 and datetime.date(y, max(m, 1), max(min(d, 28), 1)) < d1
use = [s for s in stations if s["pre"] and not ended_before(s)]
print(name, "stations", len(use), flush=True)
op, _ = session()
H = days * 24
vals = {}
for k in range(0, len(use), 80):
    chunk = use[k:k + 80]
    for attempt in range(3):
        try:
            txt = hourly_rain(op, None, [s["id"] for s in chunk], d0.year, d0.month, d0.day, d1.year, d1.month, d1.day)
            rows = list(csv.reader(io.StringIO(txt)))
            i = next(j for j, r in enumerate(rows) if r and r[0] == "年月日時")
            break
        except Exception as e:
            print("retry", k, e, flush=True); time.sleep(10); op, _ = session()
    else:
        raise SystemExit("failed")
    names, sub = rows[i - 1], rows[i + 1]
    cols = [c for c in range(1, len(names)) if names[c] and sub[c] == ""]
    assert len(cols) == len(chunk), (len(cols), len(chunk))
    for s in chunk: vals[s["id"]] = [None] * H
    for r in rows[i + 2:]:
        if not r or not r[0]: continue
        dt = datetime.datetime.strptime(r[0], "%Y/%m/%d %H:%M:%S")
        h = int((dt - datetime.datetime.combine(d0, datetime.time())).total_seconds() // 3600) - 1  # 1:00 の値は 0:00〜1:00 の雨 → 番号 0
        if not 0 <= h < H: continue
        for s, c in zip(chunk, cols):
            v = r[c].strip()
            try: vals[s["id"]][h] = float(v)
            except ValueError: pass
    print(f"{min(k + 80, len(use))}/{len(use)}", flush=True)
    time.sleep(2)
res = {"name": name, "start": d0.isoformat(), "hours": H, "stations": []}
for s in use:
    v = vals.get(s["id"])
    if not v or all(x is None for x in v): continue
    res["stations"].append({"id": s["id"], "n": s["name"], "lat": s["lat"], "lon": s["lon"], "v": v})
json.dump(res, open(out / f"rain_{name}.json", "w", encoding="utf-8"), ensure_ascii=False)
print("done", name, "with data", len(res["stations"]), flush=True)
