/* ============================================================
   燕子户外 · 光斑显色（ChromaGrid）
   ------------------------------------------------------------
   照 @react-bits/ChromaGrid 的 spotlight 用法用原生 JS 重写：
   照片平时是灰的，指针在网格里移动时，以指针为圆心的一圈范围内
   透出彩色，卡片边缘同时亮起一道强调色描边。

   原实现是 React 组件 + 自绘卡片；这里只接管「指针位置」这一件事，
   卡片结构沿用站点原有的 .route-card，不重排、不改内容。

   结构要求（每张卡）：
     <article class="route-card">
       <div class="pic">
         <img class="pic-mono" src=…>          ← 灰的那层（底下）
         <img class="pic-color" src=… aria-hidden="true">  ← 彩的那层（上面，被遮罩）
       </div>
       …
     </article>

   实现的三个变量（挂在 .route-grid 上，子元素继承）：
     --chroma-x / --chroma-y   指针相对网格的坐标
     --chroma-power            0..1，指针在场时淡入，离开时淡出
   每张卡另外算出 --chroma-ox / --chroma-oy，把全局坐标换算成卡片内坐标。
   ============================================================ */
(function () {
  "use strict";

  var grid = document.querySelector(".route-grid");
  if (!grid) return;

  /* 触屏没有 hover：不做，否则照片会一直是灰的。
     顺手把彩色层删掉，别让手机白下两份图 */
  if (!window.matchMedia || !window.matchMedia("(hover: hover)").matches) {
    var extra = document.querySelectorAll(".route-grid .pic-color");
    for (var k = 0; k < extra.length; k++) extra[k].remove();
    return;
  }

  var RADIUS = 320;     /* 光斑半径：铺得开，才不会像个圆盘 */
  var SOFTNESS = 0.9;   /* 边缘柔和度：0 是硬边圆，1 是一路渐隐到底 */
  var FADE_OUT = 0.6;   /* 离开后的收光时间 */

  /* 位置不做任何缓动：光斑圆心必须严格等于指针位置（差一帧都不行）。
     只有「亮起 / 收起」的透明度做渐变。 */

  /* 由柔和度生成 13 段 alpha 表，边缘是平滑的而不是硬边圆 */
  (function buildStops() {
    var core = Math.min(0.95, Math.max(0, 1 - SOFTNESS));
    var out = [];
    for (var i = 0; i <= 12; i++) {
      var t = i / 12;
      var u = Math.min(1, Math.max(0, (t - core) / Math.max(0.0001, 1 - core)));
      var alpha = 1 - u * u * u * (u * (u * 6 - 15) + 10);
      out.push("rgba(0, 0, 0, " + alpha.toFixed(3) + ") " + (t * 100).toFixed(1) + "%");
    }
    grid.style.setProperty("--chroma-stops", out.join(", "));
    grid.style.setProperty("--chroma-r", RADIUS + "px");
  })();

  grid.classList.add("chroma-on");

  var cards = [].slice.call(grid.querySelectorAll(".route-card"));
  var state = { x: 0, y: 0, power: 0, target: 0 };
  var raf = 0;
  var last = 0;
  var placedAt = 0;

  /* 把每张卡在网格里的位置记下来，供遮罩换算坐标 */
  function place() {
    var box = grid.getBoundingClientRect();
    for (var i = 0; i < cards.length; i++) {
      /* 用照片那层量：卡片有 1px 边框，用卡片的边会把圆心推偏 1px */
      var ref = cards[i].querySelector(".pic") || cards[i];
      var r = ref.getBoundingClientRect();
      cards[i].style.setProperty("--chroma-ox", (r.left - box.left).toFixed(2) + "px");
      cards[i].style.setProperty("--chroma-oy", (r.top - box.top).toFixed(2) + "px");
    }
    placedAt = performance.now();
  }

  /* 指针一动就把圆心钉过去，没有插值、没有延迟 */
  function syncPointer() {
    grid.style.setProperty("--chroma-x", state.x.toFixed(2) + "px");
    grid.style.setProperty("--chroma-y", state.y.toFixed(2) + "px");
  }

  function frame(now) {
    raf = 0;
    var dt = last ? Math.min(0.05, (now - last) / 1000) : 1 / 60;
    last = now;

    var span = state.target > state.power ? 0.1 : Math.max(0.02, FADE_OUT * 0.35);
    state.power += (state.target - state.power) * (1 - Math.exp(-dt / span));

    grid.style.setProperty("--chroma-power", state.power.toFixed(4));

    if (Math.abs(state.target - state.power) < 0.002) {
      state.power = state.target;
      grid.style.setProperty("--chroma-power", state.power.toFixed(4));
      last = 0;
    } else {
      raf = requestAnimationFrame(frame);
    }
  }

  function wake() {
    if (!raf) raf = requestAnimationFrame(frame);
  }

  function onMove(e) {
    /* 筛选之后卡片位置会变，隔一会儿重算一次坐标 */
    if (performance.now() - placedAt > 400) place();

    var box = grid.getBoundingClientRect();
    state.x = e.clientX - box.left;
    state.y = e.clientY - box.top;
    syncPointer();
    state.target = 1;
    wake();
  }

  function onLeave() {
    state.target = 0;
    wake();
  }

  grid.addEventListener("pointermove", onMove, { passive: true });
  grid.addEventListener("pointerdown", onMove, { passive: true });
  grid.addEventListener("pointerleave", onLeave, { passive: true });
  grid.addEventListener("pointercancel", onLeave, { passive: true });

  var ro = new ResizeObserver(function () { place(); });
  ro.observe(grid);
  for (var i = 0; i < cards.length; i++) ro.observe(cards[i]);

  window.addEventListener("resize", place, { passive: true });
  place();

  window.YzChroma = { place: place };
})();
