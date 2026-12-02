/* ============================================================
   燕子户外 · 照片雾化显影（FadeContent / mist）
   ------------------------------------------------------------
   照 @react-bits/FadeContent 的 mist 效果用原生 JS 重写：
   用 SVG feTurbulence 生成一团噪声，再用 feComponentTransfer
   按阈值逐级揭开，配合 blur 收敛，图片像从雾里慢慢显出来。

   原实现依赖 React + GSAP + ScrollTrigger；本站零依赖，所以：
   - 用 IntersectionObserver 代替 ScrollTrigger 的进入判定
   - 用 requestAnimationFrame + power2.out 代替 GSAP 的补间
   - 逐帧只改 feComponentTransfer 的 tableValues，其余静态
   - 动画结束后把滤镜整个摘掉，不残留任何开销

   用法：
     <img src="..." data-fade="mist" data-fade-delay="0.1">
   可用 effect：mist（默认）/ dissolve / pixel
   可选属性：data-fade-duration（秒，默认 1.2）、data-fade-blur（额外模糊，默认 0）
   ============================================================ */
(function () {
  "use strict";

  var reduceMotion = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  if (reduceMotion) return; /* 关了动效就什么都不做，照片正常显示 */

  var SVG_NS = "http://www.w3.org/2000/svg";

  /* 33 级阈值：sigmoid 分布，中间密两头疏，揭开时不会一顿一顿 */
  var LEVELS = [];
  for (var i = 0; i < 33; i++) LEVELS.push(1 / (1 + Math.exp(-10.8 * (i / 32 - 0.5))));

  var maskCount = 0;
  var host = null; /* 所有滤镜共用一个隐藏的 svg */

  function svgHost() {
    if (!host) {
      host = document.createElementNS(SVG_NS, "svg");
      host.setAttribute("width", "0");
      host.setAttribute("height", "0");
      host.setAttribute("aria-hidden", "true");
      host.style.cssText = "position:absolute;width:0;height:0;overflow:hidden;pointer-events:none";
      document.body.appendChild(host);
    }
    return host;
  }

  function clamp01(v) { return v < 0 ? 0 : v > 1 ? 1 : v; }

  function smoothstep(from, to, value) {
    var t = clamp01((value - from) / (to - from));
    return t * t * (3 - 2 * t);
  }

  /* 不同效果对应不同的噪声尺度与软化范围 */
  function noiseFor(kind, size) {
    if (kind === "mist") {
      return { frequency: Math.min(Math.max(4 / size, 0.004), 0.02), octaves: 3, edge: 0.35, blur: 10, block: 0 };
    }
    if (kind === "pixel") {
      var block = 2 * Math.round(Math.min(Math.max(size / 32, 6), 24) / 2);
      return { frequency: 0.5 / block, octaves: 1, edge: 0.06, blur: 0, block: block };
    }
    return { frequency: 0.6, octaves: 1, edge: 0.15, blur: 0, block: 0 };
  }

  function node(name, attrs, parent) {
    var child = document.createElementNS(SVG_NS, name);
    Object.keys(attrs).forEach(function (key) { child.setAttribute(key, String(attrs[key])); });
    parent.appendChild(child);
    return child;
  }

  function createMask(target, kind, floor, extraBlur) {
    var box = target.getBoundingClientRect();
    var cfg = noiseFor(kind, Math.sqrt(Math.max(box.width * box.height, 1)));

    var svg = svgHost();
    var id = "yz-fade-mask-" + (maskCount += 1);
    var filter = node("filter", {
      id: id,
      x: "-10%", y: "-10%", width: "120%", height: "120%",
      "color-interpolation-filters": "sRGB"
    }, svg);

    node("feTurbulence", {
      type: "fractalNoise",
      baseFrequency: cfg.frequency.toFixed(5),
      numOctaves: cfg.octaves,
      seed: Math.floor(Math.random() * 1000),
      result: "noise"
    }, filter);

    var source = "noise";

    /* pixel 效果：先把噪声量化成方块 */
    if (cfg.block > 0) {
      var dot = cfg.block / 2 - 1;
      node("feColorMatrix", {
        in: "noise", type: "matrix",
        values: "1 0 0 0 0 1 0 0 0 0 1 0 0 0 0 0 0 0 0 1",
        result: "gray"
      }, filter);
      node("feFlood", { x: dot, y: dot, width: 2, height: 2, "flood-color": "#000", result: "dot" }, filter);
      node("feComposite", { in: "dot", in2: "dot", width: cfg.block, height: cfg.block, result: "cell" }, filter);
      node("feTile", { in: "cell", result: "grid" }, filter);
      node("feComposite", { in: "gray", in2: "grid", operator: "in", result: "samples" }, filter);
      node("feMorphology", { in: "samples", operator: "dilate", radius: dot, result: "blocks" }, filter);
      source = "blocks";
    }

    /* 把噪声转成 alpha 通道，作为遮罩 */
    node("feColorMatrix", {
      in: source, type: "matrix",
      values: "0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 1.43 0 0 0 -0.21"
    }, filter);

    var curve = node("feFuncA", { type: "table" },
      node("feComponentTransfer", { result: "mask" }, filter));

    node("feComposite", { in: "SourceGraphic", in2: "mask", operator: "in" }, filter);

    var url = "url(#" + id + ")";
    var blurFrom = (cfg.blur || 0) + extraBlur;
    var state = { progress: 0 };
    var drawn = -1;

    function render() {
      var p = state.progress;
      if (p === drawn) return;
      drawn = p;

      if (p >= 1) {
        target.style.filter = "";
        target.style.visibility = "inherit";
        return;
      }

      /* 阈值前沿：从 -edge 走到 1+edge，让雾从一边推进 */
      var front = p * (1 + 2 * cfg.edge) - cfg.edge;
      var out = [];
      for (var k = 0; k < LEVELS.length; k++) {
        out.push((floor + (1 - floor) * (1 - smoothstep(front - cfg.edge, front + cfg.edge, LEVELS[k]))).toFixed(3));
      }
      curve.setAttribute("tableValues", out.join(" "));

      var blur = blurFrom * (1 - p);
      target.style.filter = blur > 0.05 ? url + " blur(" + blur.toFixed(2) + "px)" : url;
      target.style.visibility = p <= 0 && floor <= 0 ? "hidden" : "inherit";
    }

    render();

    return {
      state: state,
      render: render,
      remove: function () {
        if (filter.parentNode) filter.parentNode.removeChild(filter);
        target.style.filter = "";
        target.style.visibility = "";
      }
    };
  }

  /* power2.out，和原实现的 ease 一致 */
  function easeOut(p) { return 1 - (1 - p) * (1 - p); }

  function play(el, opts) {
    var mask = createMask(el, opts.effect, 0, opts.blur);
    var start = performance.now() + opts.delay * 1000;
    var dur = Math.max(opts.duration, 0.05) * 1000;

    function step(now) {
      var p = clamp01((now - start) / dur);
      mask.state.progress = easeOut(p);
      mask.render();
      if (p < 1) {
        requestAnimationFrame(step);
      } else {
        mask.remove();
        el.setAttribute("data-fade-done", "1");
      }
    }
    requestAnimationFrame(step);
  }

  function init() {
    var list = [].slice.call(document.querySelectorAll("[data-fade]"));
    if (!list.length) return;

    var pending = [];

    list.forEach(function (el) {
      var kind = el.getAttribute("data-fade") || "mist";
      if (kind !== "dissolve" && kind !== "pixel") kind = "mist";

      /* 同一父级里依次淡入，顺序和原实现 stagger 一致 */
      var siblings = el.parentNode ? el.parentNode.querySelectorAll("[data-fade]") : [];
      var index = 0;
      for (var i = 0; i < siblings.length; i++) {
        if (siblings[i] === el) break;
        index++;
      }

      var opts = {
        effect: kind,
        duration: parseFloat(el.getAttribute("data-fade-duration")) || 1.2,
        blur: parseFloat(el.getAttribute("data-fade-blur")) || 0, /* 原实现默认不加额外模糊 */
        delay: (parseFloat(el.getAttribute("data-fade-delay")) || 0) + index * 0.08
      };

      el.style.visibility = "hidden"; /* 没轮到之前先别露出来 */
      pending.push({ el: el, opts: opts });
    });

    if (!("IntersectionObserver" in window)) {
      pending.forEach(function (item) { item.el.style.visibility = ""; });
      return;
    }

    var io = new IntersectionObserver(function (entries) {
      entries.forEach(function (entry) {
        if (!entry.isIntersecting) return;
        var item = null;
        for (var i = 0; i < pending.length; i++) {
          if (pending[i].el === entry.target) { item = pending[i]; break; }
        }
        if (!item) return;
        io.unobserve(item.el);

        var startIt = function () { play(item.el, item.opts); };

        if (item.el.tagName === "IMG" && !item.el.complete) {
          item.el.addEventListener("load", startIt, { once: true });
          item.el.addEventListener("error", function () { item.el.style.visibility = ""; }, { once: true });
        } else {
          startIt();
        }
      });
      /* 提前一点开始：等卡片滚到画面正中时，雾已经散掉一半，
         不会出现"整块空白突然冒出照片" */
    }, { threshold: 0.01, rootMargin: "0px 0px 18% 0px" });

    pending.forEach(function (item) { io.observe(item.el); });
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }

  window.YzFade = { init: init };
})();
