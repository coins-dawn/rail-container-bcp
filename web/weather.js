// 左ペインの背景の雨（画面の飾り）。雨のシナリオに合わせて、通常の雨はしとしと、年に数回の豪雨は大雨。真上からまっすぐ落とす。
// ペインの地（カードの後ろ）にだけ描き、カードと文字、ペインの一番上のサービス名の帯には重ねない。
// 動きを減らす設定の端末では、止まった雨だけ
const PaneWeather = (() => {
  // per: 雨粒 1 つあたりの面積（px²）、v: 落ちる速さ（px/秒）、len: 雨粒の長さ、tint: 地を暗くする濃さ
  const MODES = [
    { per: 5500, v: [150, 230], len: [7, 13], w: 1, a: [0.22, 0.42], col: "70,150,170", tint: 0 },
    { per: 1500, v: [760, 1050], len: [16, 30], w: 1.3, a: [0.3, 0.58], col: "60,92,120", tint: 0.13 },
  ];
  const still = matchMedia("(prefers-reduced-motion: reduce)");
  const rnd = (a, b) => a + Math.random() * (b - a);
  let cv, cx, W = 0, H = 0, mode = MODES[0], drops = [], last = 0, running = false;

  const drop = (y) => ({ x: rnd(0, W), y, v: rnd(...mode.v), l: rnd(...mode.len), a: rnd(...mode.a) });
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
  function draw(dt) {
    cx.clearRect(0, 0, W, H);
    if (mode.tint) { cx.fillStyle = `rgba(36,56,80,${mode.tint})`; cx.fillRect(0, 0, W, H); }
    cx.lineCap = "round"; cx.lineWidth = mode.w;
    for (const d of drops) {
      d.y += d.v * dt;
      if (d.y - d.l > H) Object.assign(d, drop(-rnd(0, 60)));
      cx.strokeStyle = `rgba(${mode.col},${d.a})`;
      cx.beginPath(); cx.moveTo(d.x, d.y); cx.lineTo(d.x, d.y - d.l); cx.stroke();
    }
  }
  function loop(now) {
    if (!running) return;
    const dt = last ? Math.min(0.05, (now - last) / 1000) : 0;
    last = now;
    draw(dt);
    requestAnimationFrame(loop);
  }
  function start() {
    if (running || still.matches) return;
    running = true; last = 0; requestAnimationFrame(loop);
  }
  function stop() { running = false; if (cx) draw(0); }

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
    // 0 = 通常の雨、1 = 年に数回の豪雨
    mode(i) {
      mode = MODES[i] || MODES[0];
      if (cx && W) { fill(); draw(0); }
    },
  };
})();
