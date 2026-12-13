// 左ペインの背景の雨（画面の飾り）。雨のシナリオに合わせて、通常の雨はしとしと、年に数回の豪雨は大雨と時々の雷。
// ペインの地（カードの後ろ）にだけ描き、カードと文字の上には重ねない。
// 動きを減らす設定の端末では、止まった雨だけ（雷は出さない）
const PaneWeather = (() => {
  // per: 雨粒 1 つあたりの面積（px²）、v: 落ちる速さ（px/秒）、len: 雨粒の長さ、slant: 横に流れる割合、tint: 地を暗くする濃さ
  const MODES = [
    { per: 5500, v: [150, 230], len: [7, 13], w: 1, a: [0.22, 0.42], slant: 0.06, col: "70,150,170", tint: 0, bolt: false },
    { per: 1500, v: [760, 1050], len: [16, 30], w: 1.3, a: [0.3, 0.58], slant: 0.2, col: "60,92,120", tint: 0.13, bolt: true },
  ];
  const still = matchMedia("(prefers-reduced-motion: reduce)");
  const rnd = (a, b) => a + Math.random() * (b - a);
  let cv, cx, W = 0, H = 0, mode = MODES[0], drops = [], last = 0, nextBolt = 0, flash = null, running = false;

  const drop = (y) => ({ x: rnd(-60, W + 10), y, v: rnd(...mode.v), l: rnd(...mode.len), a: rnd(...mode.a) });
  function fill() {
    const n = Math.round((W * H) / mode.per);
    drops = Array.from({ length: n }, () => drop(rnd(-20, H)));
  }
  function resize() {
    const r = cv.getBoundingClientRect(), dpr = Math.min(2, window.devicePixelRatio || 1);
    if (!r.width || !r.height) return;
    W = r.width; H = r.height;
    cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr);
    cx.setTransform(dpr, 0, 0, dpr, 0, 0);
    fill(); draw(0);
  }
  // 稲妻: 上から下へジグザグに。途中から枝を 1 本
  function boltPath() {
    const main = [[rnd(W * 0.2, W * 0.8), -10]], end = rnd(H * 0.35, H * 0.7);
    let [x, y] = main[0];
    while (y < end) { x += rnd(-30, 30); y += rnd(18, 42); main.push([x, y]); }
    const k = Math.max(1, Math.floor(rnd(2, main.length - 1))), side = Math.random() < 0.5 ? -1 : 1, branch = [main[k]];
    [x, y] = main[k];
    for (let i = 0; i < 4; i++) { x += side * rnd(8, 28); y += rnd(14, 32); branch.push([x, y]); }
    return [main, branch];
  }
  // 光り方: 2 回またたいて消える（1 秒に 2 回まで）
  function flashLevel(t) {
    if (t < 70) return 1;
    if (t < 130) return 0.2;
    if (t < 210) return 0.8;
    return Math.max(0, 0.8 * Math.exp(-(t - 210) / 260));
  }
  function draw(dt) {
    cx.clearRect(0, 0, W, H);
    if (mode.tint) { cx.fillStyle = `rgba(36,56,80,${mode.tint})`; cx.fillRect(0, 0, W, H); }
    const fl = flash ? flashLevel(performance.now() - flash.t0) : 0;
    if (fl > 0) { cx.fillStyle = `rgba(255,255,255,${0.32 * fl})`; cx.fillRect(0, 0, W, H); }
    cx.lineCap = "round"; cx.lineWidth = mode.w;
    for (const d of drops) {
      d.y += d.v * dt; d.x += d.v * mode.slant * dt;
      if (d.y - d.l > H) Object.assign(d, drop(-rnd(0, 60)));
      cx.strokeStyle = `rgba(${mode.col},${d.a})`;
      cx.beginPath(); cx.moveTo(d.x, d.y); cx.lineTo(d.x - d.l * mode.slant, d.y - d.l); cx.stroke();
    }
    if (fl > 0) {
      // 明るい地の上でも見えるよう、白い芯のまわりを青紫に光らせる
      cx.save(); cx.lineJoin = "round"; cx.lineCap = "round"; cx.shadowColor = "rgba(88,80,236,.9)"; cx.shadowBlur = 18;
      for (const [path, w] of [[flash.p[0], 2.6], [flash.p[1], 1.5]]) {
        cx.beginPath(); path.forEach(([x, y], i) => (i ? cx.lineTo(x, y) : cx.moveTo(x, y)));
        cx.strokeStyle = `rgba(98,90,240,${0.8 * fl})`; cx.lineWidth = w * 2.6; cx.stroke();
        cx.strokeStyle = `rgba(255,255,255,${fl})`; cx.lineWidth = w; cx.stroke();
      }
      cx.restore();
    } else if (flash && performance.now() - flash.t0 > 300) flash = null;
  }
  function loop(now) {
    if (!running) return;
    const dt = last ? Math.min(0.05, (now - last) / 1000) : 0;
    last = now;
    if (mode.bolt && now > nextBolt) { flash = { t0: now, p: boltPath() }; nextBolt = now + rnd(5000, 11000); }
    draw(dt);
    requestAnimationFrame(loop);
  }
  function start() {
    if (running || still.matches) return;
    running = true; last = 0; requestAnimationFrame(loop);
  }
  function stop() { running = false; flash = null; if (cx) draw(0); }

  return {
    init(pane) {
      const box = document.createElement("div");
      box.className = "pane-rain"; box.setAttribute("aria-hidden", "true");
      box.innerHTML = "<canvas></canvas>";
      pane.prepend(box);
      cv = box.firstChild; cx = cv.getContext("2d");
      new ResizeObserver(resize).observe(box);
      still.addEventListener?.("change", () => (still.matches ? stop() : start()));
      start();
    },
    // 確かめる用: すぐに雷を 1 回（豪雨のときだけ）
    bolt() { if (mode.bolt && W) flash = { t0: performance.now(), p: boltPath() }; },
    // 0 = 通常の雨、1 = 年に数回の豪雨
    mode(i) {
      mode = MODES[i] || MODES[0];
      flash = null; nextBolt = performance.now() + rnd(1500, 3500);
      if (cx && W) { fill(); draw(0); }
    },
  };
})();
