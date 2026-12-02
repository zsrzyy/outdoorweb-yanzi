/* ============================================================
   燕子户外 · TechText（原生实现，零依赖）
   ------------------------------------------------------------
   效果：鼠标扫过的字母从实心渐变成虚线矢量轮廓，带选择框、
   尺寸标签、闪烁小方点、拖动回弹、点击弹跳、空闲自动扫过。

   用法：
     <div class="tech-text" data-tech-text="燕子户外"
          data-reach="200" data-specks="14" data-guides="false"></div>

   为什么不用 shadcn 的原版：那个依赖 React + Tailwind + 构建链，
   本站是零构建的纯静态页。这里用 Canvas 复刻同一套视觉语言。
   ============================================================ */
(function () {
  "use strict";

  var DEFAULTS = {
    text: "燕子户外",
    fontFamily: '"Noto Serif SC", "Songti SC", serif',
    fontWeight: 900,
    fontSize: 150,        /* 最大字号，容器窄了会自动缩 */
    letterSpacing: -0.04, /* em */
    color: "#ece7dc",
    accentColor: "#e8703a",
    reveal: "area",       /* area | letter | off */
    reach: 200,           /* 影响半径 px */
    softness: 0.7,        /* 0 = 硬边 */
    dashLength: 4,
    dashGap: 3,
    strokeWidth: 1.4,
    specks: 14,           /* 每个字母周围的小方点数，0 关闭 */
    selection: true,
    labels: true,
    draggable: true,
    bounce: 0.4,
    clickKick: true,
    sweep: false,         /* 默认关：只有指针在字上才有反应，不自己动 */
    sweepSpeed: 1
  };

  function clamp(v, a, b) { return v < a ? a : (v > b ? b : v); }

  function smoothstep(edge0, edge1, x) {
    var t = clamp((x - edge0) / Math.max(0.0001, edge1 - edge0), 0, 1);
    return t * t * (3 - 2 * t);
  }

  /* 每个字母的小方点：按字母种子生成，位置稳定，只闪不跳 */
  function seedRand(seed) {
    var s = seed * 9301 + 49297;
    return function () {
      s = (s * 9301 + 49297) % 233280;
      return s / 233280;
    };
  }

  function TechText(root, opts) {
    this.root = root;
    this.o = {};
    for (var k in DEFAULTS) this.o[k] = DEFAULTS[k];
    if (opts) for (var j in opts) if (opts[j] !== undefined) this.o[j] = opts[j];

    this.letters = [];
    this.pointer = { x: 0, y: 0, active: false };
    this.drag = null;
    this.raf = 0;
    this.t0 = performance.now();

    this.build();
    this.bind();
    this.loop = this.loop.bind(this);
    this.raf = requestAnimationFrame(this.loop);
  }

  /* ---------- 建 DOM 与画布 ---------- */

  TechText.prototype.build = function () {
    var o = this.o, root = this.root;

    root.classList.add("tech-text");
    root.innerHTML = "";

    /* 真文本留给读屏和 SEO，画布只负责视觉 */
    var sr = document.createElement("span");
    sr.className = "tech-sr";
    sr.textContent = o.text;
    root.appendChild(sr);

    var cv = document.createElement("canvas");
    cv.setAttribute("aria-hidden", "true");
    root.appendChild(cv);

    this.canvas = cv;
    this.ctx = cv.getContext("2d");
    this.resize();
  };

  /* ---------- 尺寸与排字 ---------- */

  TechText.prototype.resize = function () {
    var o = this.o, root = this.root, cv = this.canvas;
    var W = root.clientWidth || 640;
    var dpr = Math.min(window.devicePixelRatio || 1, 2);

    /* 先按最大字号排一遍，超宽就等比缩 */
    var fs = o.fontSize;
    var probe = document.createElement("canvas").getContext("2d");
    var fit = function (size) {
      probe.font = o.fontWeight + " " + size + "px " + o.fontFamily;
      var total = 0;
      for (var i = 0; i < o.text.length; i++) {
        total += probe.measureText(o.text[i]).width + o.letterSpacing * size;
      }
      return total;
    };

    var guard = 0;
    while (fit(fs) > W * 0.92 && fs > 18 && guard++ < 60) fs *= 0.92;

    /* 画布要比字高一些：顶部留给选择框的尺寸标签，底部留给下伸部 */
    var lineH = fs * 1.52;
    var H = Math.round(lineH);

    cv.width = Math.round(W * dpr);
    cv.height = Math.round(H * dpr);
    cv.style.width = W + "px";
    cv.style.height = H + "px";

    var ctx = this.ctx;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.textBaseline = "alphabetic";
    ctx.textAlign = "left";

    this.W = W;
    this.H = H;
    this.fontSize = fs;
    this.baseline = Math.round(fs * 1.06);

    /* 逐字测量，记下每个字母的矩形和种子点 */
    ctx.font = o.fontWeight + " " + fs + "px " + o.fontFamily;
    var totalW = 0;
    var metrics = [];
    for (var i = 0; i < o.text.length; i++) {
      var m = ctx.measureText(o.text[i]);
      var adv = m.width + o.letterSpacing * fs;
      metrics.push({ ch: o.text[i], adv: adv, m: m });
      totalW += adv;
    }

    /* 居中 */
    var x = (W - totalW) / 2;
    var old = this.letters;
    var letters = [];

    for (var k = 0; k < metrics.length; k++) {
      var it = metrics[k];
      var bb = it.m;
      var L = {
        char: it.ch,
        x: x,
        w: it.adv,
        gw: bb.width,
        left: bb.actualBoundingBoxLeft || 0,
        right: bb.actualBoundingBoxRight || bb.width,
        asc: bb.actualBoundingBoxAscent || this.fontSize * 0.72,
        desc: bb.actualBoundingBoxDescent || 0,
        ox: 0, oy: 0, vx: 0, vy: 0,
        t: 0, kick: 0,
        ghost: 0,   /* 点击后残留的轮廓 */
        specks: []
      };

      if (it.ch.trim()) {
        var rnd = seedRand(k + 1);
        var n = o.specks;
        for (var s = 0; s < n; s++) {
          L.specks.push({
            dx: (rnd() - 0.5) * 1.5,
            dy: (rnd() - 0.5) * 1.4,
            size: 1.4 + rnd() * 2.2,
            phase: rnd() * Math.PI * 2,
            rate: 0.7 + rnd() * 1.4
          });
        }
      }

      /* 保留拖动中的偏移，避免 resize 打断手感 */
      if (old[k] && old[k].char === L.char) {
        L.ox = old[k].ox; L.oy = old[k].oy;
        L.vx = old[k].vx; L.vy = old[k].vy;
        L.t = old[k].t; L.doneIntro = old[k].doneIntro;
      }

      letters.push(L);
      x += it.adv;
    }

    this.letters = letters;
  };

  /* ---------- 事件 ---------- */

  TechText.prototype.bind = function () {
    var self = this, root = this.root, o = this.o;

    var pos = function (e) {
      var r = self.canvas.getBoundingClientRect();
      return { x: e.clientX - r.left, y: e.clientY - r.top };
    };

    root.addEventListener("pointermove", function (e) {
      var p = pos(e);
      self.pointer.x = p.x;
      self.pointer.y = p.y;
      self.pointer.active = true;

      if (self.drag) {
        var L = self.drag.letter;
        L.ox = p.x - self.drag.px;
        L.oy = p.y - self.drag.py;
        L.vx = 0; L.vy = 0;
      }
    });

    root.addEventListener("pointerleave", function () {
      self.pointer.active = false;
      self.pointer.x = -9999;
    });

    if (o.draggable) {
      root.addEventListener("pointerdown", function (e) {
        var L = self.hit(e);
        if (!L) return;
        e.preventDefault();
        root.setPointerCapture(e.pointerId);
        var p = pos(e);
        self.drag = { letter: L, px: p.x - L.ox, py: p.y - L.oy, moved: false };

        if (o.clickKick && !L.kicked) {
          L.vy = -Math.max(6, self.fontSize * 0.09);
          L.kicked = true;
          setTimeout(function () { L.kicked = false; }, 260);

          /* 点击涟漪：邻居依次被带一下，并各留一圈残影 */
          var idx = self.letters.indexOf(L);
          for (var d = 1; d <= 2; d++) {
            [idx - d, idx + d].forEach(function (ni) {
              var N = self.letters[ni];
              if (!N) return;
              setTimeout(function () {
                N.vy = -Math.max(3, self.fontSize * 0.04) / d;
                N.ghost = 0.85;
              }, 60 * d);
            });
          }
        }
      });

      root.addEventListener("pointerup", function (e) {
        if (self.drag) {
          self.drag = null;
          try { root.releasePointerCapture(e.pointerId); } catch (err) { /* 忽略 */ }
        }
      });
    }
  };

  /* 命中测试：返回鼠标下的字母 */
  TechText.prototype.hit = function (e) {
    var r = this.canvas.getBoundingClientRect();
    var x = e.clientX - r.left, y = e.clientY - r.top;
    for (var i = 0; i < this.letters.length; i++) {
      var L = this.letters[i];
      if (!L.char.trim()) continue;
      var lx = L.x + L.ox - L.left;
      var rx = L.x + L.ox + L.right;
      var top = this.baseline + L.oy - L.asc;
      var bot = this.baseline + L.oy + L.desc;
      if (x >= lx && x <= rx && y >= top && y <= bot) return L;
    }
    return null;
  };

  /* ---------- 揭示强度 ---------- */

  TechText.prototype.revealAt = function (L, mx, my) {
    var o = this.o;
    if (o.reveal === "off") return 0;

    var cx = L.x + L.ox + L.w / 2;
    var cy = this.baseline + L.oy - this.fontSize * 0.32;
    var d = Math.sqrt((mx - cx) * (mx - cx) + (my - cy) * (my - cy));

    if (o.reveal === "letter") {
      /* 只点亮指针正下方的那一个字母 */
      return d < L.w * 0.7 ? 1 : 0;
    }
    var inner = o.reach * (1 - o.softness);
    return 1 - smoothstep(inner, o.reach, d);
  };

  /* ---------- 主循环 ---------- */

  TechText.prototype.loop = function (now) {
    var o = this.o, ctx = this.ctx, L = this.letters;
    var t = (now - this.t0) / 1000;

    ctx.clearRect(0, 0, this.W, this.H);

    /* 指针不在时，用一个来回移动的虚拟光标做空闲扫过 */
    var mx = this.pointer.x, my = this.pointer.y;
    if (!this.pointer.active && o.sweep) {
      var span = this.W * 0.9;
      mx = this.W * 0.05 + (Math.sin(t * 0.55 * o.sweepSpeed - Math.PI / 2) * 0.5 + 0.5) * span;
      my = this.baseline - this.fontSize * 0.4;
    }

    var activeIdx = -1, activeT = 0;

    for (var i = 0; i < L.length; i++) {
      var it = L[i];

      /* 弹簧回位 */
      var k = 0.16, damp = 1 - o.bounce * 0.36;
      it.vx += (0 - it.ox) * k;
      it.vy += (0 - it.oy) * k;
      it.vx *= damp;
      it.vy *= damp;
      it.ox += it.vx;
      it.oy += it.vy;

      if (Math.abs(it.ox) < 0.02 && Math.abs(it.oy) < 0.02 &&
          Math.abs(it.vx) < 0.02 && Math.abs(it.vy) < 0.02) {
        it.ox = it.oy = it.vx = it.vy = 0;
      }

      /* 目标是即时算的，但显示上缓一下，进出都不至于硬跳 */
      var target = this.revealAt(it, mx, my);
      it.t += (target - it.t) * (target > it.t ? 0.28 : 0.18);
      if (it.t < 0.004) it.t = 0;
      if (it.t > 0.996) it.t = 1;
      if (it.t > activeT) { activeT = it.t; activeIdx = i; }

      if (it.ghost > 0) it.ghost = Math.max(0, it.ghost - 0.012);
    }

    /* 绘制 */
    ctx.font = o.fontWeight + " " + this.fontSize + "px " + o.fontFamily;
    ctx.textBaseline = "alphabetic";
    ctx.textAlign = "left";

    for (var j = 0; j < L.length; j++) this.drawLetter(L[j]);

    if (o.selection && activeIdx >= 0 && activeT > 0.14) {
      this.drawSelection(L[activeIdx], activeT);
    }
    if (o.specks > 0) this.drawSpecks(t, mx, my);

    this.raf = requestAnimationFrame(this.loop);
  };

  TechText.prototype.drawLetter = function (L) {
    if (!L.char.trim()) return;
    var o = this.o, ctx = this.ctx;
    var x = L.x + L.ox;
    var y = this.baseline + L.oy;

    /* 残影：点击涟漪留下的轮廓 */
    if (L.ghost > 0.01) {
      ctx.save();
      ctx.globalAlpha = L.ghost * 0.5;
      ctx.strokeStyle = o.accentColor;
      ctx.lineWidth = 1;
      ctx.setLineDash([2, 4]);
      ctx.strokeText(L.char, x, y);
      ctx.restore();
    }

    /* 实心部分 */
    if (L.t < 0.995) {
      ctx.save();
      ctx.globalAlpha = 1 - L.t;
      ctx.fillStyle = o.color;
      ctx.fillText(L.char, x, y);
      ctx.restore();
    }

    /* 虚线轮廓 */
    if (L.t > 0.005) {
      ctx.save();
      ctx.globalAlpha = L.t;
      ctx.strokeStyle = o.color;
      ctx.lineWidth = o.strokeWidth;
      ctx.setLineDash([o.dashLength, o.dashGap]);
      ctx.strokeText(L.char, x, y);
      ctx.restore();
    }
  };

  /* 选择框：四角 + 顶部尺寸标签 */
  TechText.prototype.drawSelection = function (L, t) {
    var ctx = this.ctx, o = this.o, fs = this.fontSize;
    var pad = fs * 0.06;

    var lx = L.x + L.ox - L.left - pad;
    var rx = L.x + L.ox + L.right + pad;
    var top = this.baseline + L.oy - L.asc - pad;
    var bot = this.baseline + L.oy + L.desc + pad;

    ctx.save();
    ctx.globalAlpha = t;
    ctx.strokeStyle = o.accentColor;
    ctx.lineWidth = 1;

    /* 细框 */
    ctx.setLineDash([]);
    ctx.globalAlpha = t * 0.35;
    ctx.strokeRect(lx, top, rx - lx, bot - top);

    /* 四角 */
    ctx.globalAlpha = t;
    ctx.lineWidth = 2;
    var c = Math.min(12, (rx - lx) * 0.28);
    [[lx, top, 1, 1], [rx, top, -1, 1], [lx, bot, 1, -1], [rx, bot, -1, -1]].forEach(function (p) {
      ctx.beginPath();
      ctx.moveTo(p[0] + c * p[2], p[1]);
      ctx.lineTo(p[0], p[1]);
      ctx.lineTo(p[0], p[1] + c * p[3]);
      ctx.stroke();
    });

    if (o.labels) {
      ctx.font = '500 10px ui-monospace, "SFMono-Regular", Menlo, monospace';
      ctx.fillStyle = o.accentColor;
      ctx.globalAlpha = t * 0.95;

      var label = L.char + " · " + Math.round(fs) + "px";
      if (Math.abs(L.ox) > 2 || Math.abs(L.oy) > 2) {
        label = L.char + " · " + Math.round(L.ox) + " / " + Math.round(L.oy);
      }
      var tw = ctx.measureText(label).width;
      var tx = clamp(rx - tw, 2, this.W - tw - 2);
      ctx.fillText(label, tx, top - 6);
    }

    ctx.restore();
  };

  /* 小方点：围着活跃字母闪烁 */
  TechText.prototype.drawSpecks = function (t, mx, my) {
    var ctx = this.ctx, o = this.o;

    ctx.save();
    ctx.fillStyle = o.accentColor;

    for (var i = 0; i < this.letters.length; i++) {
      var L = this.letters[i];
      if (L.t < 0.2) continue;

      var cx = L.x + L.ox + L.w / 2;
      var cy = this.baseline + L.oy - this.fontSize * 0.3;
      var d = Math.sqrt((mx - cx) * (mx - cx) + (my - cy) * (my - cy));
      var near = 1 - clamp(d / (o.reach * 0.85), 0, 1);
      if (near <= 0) continue;

      for (var s = 0; s < L.specks.length; s++) {
        var sp = L.specks[s];
        var blink = 0.5 + 0.5 * Math.sin(t * sp.rate * 3 + sp.phase);
        var a = near * L.t * blink;
        if (a < 0.04) continue;

        var px = L.x + L.ox + L.w * sp.dx;
        var py = this.baseline + L.oy - this.fontSize * 0.32 + this.fontSize * sp.dy * 0.6;

        ctx.globalAlpha = a * 0.9;
        ctx.fillRect(px, py, sp.size, sp.size);
      }
    }
    ctx.restore();
  };

  /* ---------- 外部接口 ---------- */

  TechText.prototype.setText = function (text) {
    this.o.text = text;
    this.resize();
  };

  TechText.prototype.setOptions = function (opts) {
    for (var k in opts) if (k in DEFAULTS) this.o[k] = opts[k];
    this.resize();
  };

  TechText.prototype.destroy = function () {
    cancelAnimationFrame(this.raf);
    this.root.innerHTML = "";
  };

  /* ---------- 自动挂载 ---------- */

  function mountAll() {
    var nodes = document.querySelectorAll("[data-tech-text]");
    Array.prototype.forEach.call(nodes, function (n) {
      if (n.__tech) return;
      var o = { text: n.getAttribute("data-tech-text") || undefined };
      ["reach", "softness", "specks", "dashLength", "dashGap", "strokeWidth", "fontSize", "reveal"]
        .forEach(function (k) {
          var v = n.getAttribute("data-" + k);
          if (v === null) return;
          o[k] = (k === "reveal") ? v : parseFloat(v);
        });
      if (n.getAttribute("data-color")) o.color = n.getAttribute("data-color");
      if (n.getAttribute("data-accent")) o.accentColor = n.getAttribute("data-accent");
      if (n.getAttribute("data-sweep") === "true") o.sweep = true;

      n.__tech = new TechText(n, o);
    });

    /* 字体加载完成后重量一次，否则用的是回退字体 */
    if (document.fonts && document.fonts.ready) {
      document.fonts.ready.then(function () {
        Array.prototype.forEach.call(nodes, function (n) {
          if (n.__tech) n.__tech.resize();
        });
      });
    }
  }

  var rt = 0;
  window.addEventListener("resize", function () {
    clearTimeout(rt);
    rt = setTimeout(mountAll, 160);
  });

  window.YzTechText = TechText;

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", mountAll);
  } else {
    mountAll();
  }
})();
