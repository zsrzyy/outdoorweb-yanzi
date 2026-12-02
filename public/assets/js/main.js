/* 燕子户外 — 全站交互 */
(function () {
  "use strict";

  /* 导航: 随滚动连续加深（0→480px 平滑曲线映射到 --nav-t 0→1，慢速渐变） */
  var nav = document.querySelector(".nav");
  if (nav) {
    var navTicking = false;
    var navPaint = function () {
      navTicking = false;
      var y = window.scrollY || document.documentElement.scrollTop || 0;
      var t = Math.min(1, y / 480);
      t = t * t * (3 - 2 * t); /* smoothstep：起步缓、中段顺、收尾缓 */
      nav.style.setProperty("--nav-t", t.toFixed(3));
    };
    window.addEventListener("scroll", function () {
      if (!navTicking) {
        navTicking = true;
        requestAnimationFrame(navPaint);
      }
    }, { passive: true });
    navPaint();
  }

  /* 移动端菜单 */
  var menuBtn = document.querySelector(".menu-btn");
  if (menuBtn && nav) {
    menuBtn.addEventListener("click", function () {
      var open = nav.classList.toggle("open");
      menuBtn.setAttribute("aria-expanded", open ? "true" : "false");
      menuBtn.textContent = open ? "✕" : "☰";
    });
    nav.querySelectorAll(".nav-links a").forEach(function (a) {
      a.addEventListener("click", function () {
        nav.classList.remove("open");
        menuBtn.textContent = "☰";
      });
    });
  }

  /* 滚动显现 */
  var revealEls = document.querySelectorAll(".rv");
  if (revealEls.length) {
    var io = new IntersectionObserver(function (entries) {
      entries.forEach(function (e) {
        if (e.isIntersecting) {
          e.target.classList.add("in");
          io.unobserve(e.target);
        }
      });
    }, { threshold: 0.12, rootMargin: "0px 0px -6% 0px" });
    revealEls.forEach(function (el) { io.observe(el); });
  }

  /* 横向画廊: 拖拽滚动 */
  document.querySelectorAll(".rail").forEach(function (rail) {
    var down = false, startX = 0, startLeft = 0, moved = false;
    rail.addEventListener("pointerdown", function (e) {
      down = true; moved = false;
      startX = e.clientX;
      startLeft = rail.scrollLeft;
      rail.classList.add("dragging");
    });
    window.addEventListener("pointerup", function () {
      down = false;
      rail.classList.remove("dragging");
    });
    window.addEventListener("pointermove", function (e) {
      if (!down) return;
      var dx = e.clientX - startX;
      if (Math.abs(dx) > 4) moved = true;
      rail.scrollLeft = startLeft - dx;
    });
    rail.addEventListener("click", function (e) {
      if (moved) { e.preventDefault(); e.stopPropagation(); }
    }, true);
  });

  /* 页脚年份 */
  document.querySelectorAll("[data-year]").forEach(function (el) {
    el.textContent = new Date().getFullYear();
  });
})();
