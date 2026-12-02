/* ============================================================
   燕子户外 · 留言便签的「撕票根」
   ------------------------------------------------------------
   照 @react-bits/TearTicket 的手感做简化版：
   便签右侧那条窄边是票根，抓住它往外拉，票根会绕着另一端转开，
   齿孔位置冒出纸纤维；拉过 14° 松手就撕下来飞走，票面边缘变成毛边。

   和原组件的区别：原版用 SVG 逐段生成齿孔路径 + 纤维物理；
   这里的纸张是 CSS 拼的，只做「转动 → 断开 → 掉落」三个状态，
   保证 20 张便签同时在场也不卡。

   用法（由 wall.html 调用）：
     YzTicket.bind(noteEl, id)
   ============================================================ */
(function () {
  "use strict";

  var MAX_ANGLE = 55;      /* 拉到头最多转多少度 */
  var TEAR_AT = 14;        /* 超过这个角度松手就算撕下来 */
  var SPAN = 64;           /* 拉多少像素到满角度 */

  function clamp(v, lo, hi) { return v < lo ? lo : v > hi ? hi : v; }

  function bind(note, id) {
    var stub = note.querySelector(".note-stub");
    var body = note.querySelector(".note-body");
    if (!stub || !body || stub.dataset.bound) return;
    stub.dataset.bound = "1";

    var drag = null;

    function start(e) {
      if (note.hasAttribute("data-torn")) return;
      if (e.pointerType === "mouse" && e.button !== 0) return;
      try { stub.setPointerCapture(e.pointerId); } catch (err) { /* 忽略 */ }

      var r = stub.getBoundingClientRect();
      var topHalf = e.clientY < r.top + r.height / 2;

      stub.style.transition = "none";
      stub.style.transformOrigin = topHalf ? "left 100%" : "left 0%";
      note.classList.add("tearing");

      drag = {
        id: e.pointerId,
        x: e.clientX,
        sign: topHalf ? 1 : -1,
        topHalf: topHalf,
        angle: 0
      };
      e.preventDefault();
    }

    function move(e) {
      if (!drag || e.pointerId !== drag.id) return;
      var dx = Math.max(0, e.clientX - drag.x);
      var ang = clamp((dx / SPAN) * MAX_ANGLE, 0, MAX_ANGLE);
      drag.angle = ang;
      stub.style.transform =
        "translateX(" + (ang * 0.12).toFixed(1) + "px) rotate(" + (drag.sign * ang).toFixed(2) + "deg)";
      note.style.setProperty("--tear", (ang / MAX_ANGLE).toFixed(3));
    }

    function end(e) {
      if (!drag || e.pointerId !== drag.id) return;
      var ang = drag.angle;
      var topHalf = drag.topHalf;
      var sign = drag.sign;
      drag = null;
      note.classList.remove("tearing");
      try { stub.releasePointerCapture(e.pointerId); } catch (err) { /* 忽略 */ }

      if (ang >= TEAR_AT) tear(topHalf, sign, ang);
      else {
        stub.style.transition = "transform 0.5s cubic-bezier(0.22, 1, 0.36, 1)";
        stub.style.transform = "";
        note.style.setProperty("--tear", 0);
      }
    }

    function tear(topHalf, sign, ang) {
    note.style.setProperty("--tear", 0);

    stub.style.transition = "transform 0.62s cubic-bezier(0.3, 0.7, 0.4, 1), opacity 0.62s ease";
    stub.style.transform =
      "translate(" + (40 + ang).toFixed(0) + "px, " + (topHalf ? -46 : 46) + "px) rotate(" +
      (sign * (ang + 32)).toFixed(0) + "deg)";
    stub.style.opacity = "0";

    note.dataset.tearAt = String(Date.now());

    /* 等票根飞走之后再收起，不然会瞬间消失 */
    setTimeout(function () {
      note.setAttribute("data-torn", "");
      note.classList.add("just-torn");
      stub.setAttribute("aria-hidden", "true");
      stub.removeAttribute("tabindex");
      /* 撕完给个能贴回去的入口，别让人以为留言丢了 */
      if (!note.querySelector(".tt-undo")) {
        var undo = document.createElement("span");
        undo.className = "tt-undo";
        undo.textContent = "票根已撕下 · 点一下贴回";
        note.appendChild(undo);
      }
    }, 620);

    if (id != null && window.YzTornMark) window.YzTornMark(id);
  }

  /* 撕下来之后点一下还能贴回去（留言别真的弄丢） */
  function restore() {
    if (!note.hasAttribute("data-torn")) return;
    if (Date.now() - Number(note.dataset.tearAt || 0) < 900) return;
    var s2 = note.querySelector(".note-stub");
    note.removeAttribute("data-torn");
    note.classList.remove("just-torn");
    var undo = note.querySelector(".tt-undo");
    if (undo) undo.remove();
    if (s2) {
      s2.style.transition = "none";
      s2.style.transform = "";
      s2.style.opacity = "";
      s2.setAttribute("tabindex", "0");
      s2.removeAttribute("aria-hidden");
    }
    if (id != null && window.YzTornUndo) window.YzTornUndo(id);
  }

    note.addEventListener("click", function (e) {
      if (!note.hasAttribute("data-torn")) return;
      if (e.target.closest("button, a, .note-stub")) return;
      restore();
    });

    stub.addEventListener("pointerdown", start);
    stub.addEventListener("pointermove", move);
    stub.addEventListener("pointerup", end);
    stub.addEventListener("pointercancel", end);

    /* 键盘也能撕：聚焦后按 Enter / 空格 */
    stub.addEventListener("keydown", function (e) {
      if (e.key !== "Enter" && e.key !== " ") return;
      e.preventDefault();
      if (e.repeat) return;
      note.classList.add("tearing");
      tear(true, 1, TEAR_AT);
    });
  }

  window.YzTicket = { bind: bind };
})();
