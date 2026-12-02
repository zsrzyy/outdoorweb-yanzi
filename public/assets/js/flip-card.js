/* ============================================================
   燕子户外 · 翻面卡（FlipCard）
   ------------------------------------------------------------
   照 @react-bits/FlipCard 用原生 JS 重写，去掉 React + Motion：
   - 3D 翻转：rotateY + 弹簧（stiffness 170 / damping 20）
   - 拖动翻面：横向拖拽，松手按速度决定翻到哪一面
   - 悬停倾斜：指针位置带出 rotateX / rotateY，最大 ±tiltMax
   - 眩光：跟着指针走的径向高光，悬停时亮起
   - 投影：随翻转角度收缩 / 变淡
   - 键盘：Enter / 空格 也能翻
   - 减弱动效：直接切面，不做动画

   用法（结构写死在 HTML 里，利于 SEO 与无障碍）：
     <div class="flip-card" data-flip data-tilt="12" aria-label="...">
       <span class="flip-card__shadow" aria-hidden="true"></span>
       <div class="flip-card__rotor">
         <div class="flip-card__face flip-card__face--front">...</div>
         <div class="flip-card__face flip-card__face--back">...</div>
       </div>
     </div>
   ============================================================ */
(function () {
  "use strict";

  var reduce = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  var SLOP_FINE = 4;
  var SLOP_COARSE = 8;
  var FLING = 0.16;
  var HISTORY_MS = 90;

  var cards = [];

  function clamp(v, lo, hi) { return v < lo ? lo : v > hi ? hi : v; }
  function snap(deg) { return Math.round(deg / 180) * 180; }
  function isBack(deg) { return Math.abs(Math.round(deg / 180)) % 2 === 1; }

  function spring(state, target, k, c, m, dt) {
    var a = (-k * (state.x - target) - c * state.v) / m;
    state.v += a * dt;
    state.x += state.v * dt;
  }

  function Card(root) {
    this.root = root;
    this.rotor = root.querySelector(".flip-card__rotor");
    this.shadow = root.querySelector(".flip-card__shadow");
    this.glare = root.querySelector(".flip-card__glare");
    if (!this.rotor) return;

    this.axis = root.getAttribute("data-axis") === "x" ? "x" : "y";
    this.tiltMax = parseFloat(root.getAttribute("data-tilt")) || 0;
    this.hoverScale = parseFloat(root.getAttribute("data-hover-scale")) || 1.03;
    this.perspective = parseFloat(root.getAttribute("data-perspective")) || 1100;
    this.stiffness = parseFloat(root.getAttribute("data-stiffness")) || 170;
    this.damping = parseFloat(root.getAttribute("data-damping")) || 20;
    this.draggable = root.hasAttribute("data-draggable");

    this.angle = 0;
    this.vel = 0;
    this.target = 0;
    this.tilt = { x: 0, y: 0, vx: 0, vy: 0 };
    this.tiltTo = { x: 0, y: 0 };
    this.lift = { x: 1, v: 0 };
    this.sheen = { x: 0, v: 0 };
    this.gx = 50;
    this.gy = 50;
    this.grip = null;
    this.hovering = false;
    this.raf = 0;
    this.last = 0;
    this.flipped = false;

    this.bind();
    this.render();
    this.syncA11y();
  }

  Card.prototype.bind = function () {
    var self = this;
    var root = this.root;

    root.addEventListener("pointerdown", function (e) {
      if (e.button !== 0) return;
      try { root.setPointerCapture(e.pointerId); } catch (err) { /* 忽略 */ }
      self.grip = {
        id: e.pointerId,
        x: e.clientX,
        y: e.clientY,
        base: self.angle,
        moved: false,
        slop: e.pointerType === "touch" ? SLOP_COARSE : SLOP_FINE,
        hist: []
      };
      self.hovering = true;
      self.wake();
    });

    root.addEventListener("pointermove", function (e) {
      var g = self.grip;

      if (g && g.id === e.pointerId) {
        var d = self.axis === "x" ? e.clientY - g.y : e.clientX - g.x;
        if (!g.moved) {
          if (Math.abs(d) < g.slop || !self.draggable || reduce) return;
          g.moved = true;
          root.setAttribute("data-dragging", "");
          self.tiltTo.x = 0;
          self.tiltTo.y = 0;
          self.tilt.x = self.tilt.y = 0;
          self.tilt.vx = self.tilt.vy = 0;
          self.sheen.x = 0;
          self.sheen.v = 0;
        }
        var w = root.clientWidth || 1;
        var h = root.clientHeight || 1;
        var span = self.axis === "x" ? h : w;
        self.angle = g.base + (self.axis === "x" ? -1 : 1) * (d / span) * 180;
        self.vel = 0;
        self.target = self.angle;
        var now = performance.now();
        g.hist.push({ t: now, v: self.angle });
        while (g.hist.length > 2 && now - g.hist[0].t > HISTORY_MS) g.hist.shift();
        self.render();
        return;
      }

      /* 悬停倾斜 + 眩光 */
      if (reduce || !self.tiltMax || e.pointerType === "touch") return;
      var r = root.getBoundingClientRect();
      var px = clamp((e.clientX - r.left) / r.width, 0, 1);
      var py = clamp((e.clientY - r.top) / r.height, 0, 1);
      self.tiltTo.x = (0.5 - py) * 2 * self.tiltMax;
      self.tiltTo.y = (px - 0.5) * 2 * self.tiltMax;
      self.gx = px * 100;
      self.gy = py * 100;
      self.sheen.x = 1;
      self.wake();
    });

    function release(e, cancelled) {
      var g = self.grip;
      if (!g || g.id !== e.pointerId) return;
      self.grip = null;
      try { if (root.hasPointerCapture(e.pointerId)) root.releasePointerCapture(e.pointerId); } catch (err) { /* 忽略 */ }
      root.removeAttribute("data-dragging");

      if (e.pointerType === "touch" || !root.matches(":hover")) self.rest();

      if (!g.moved) {
        if (!cancelled) self.flip();
        else self.settle(self.target);
        return;
      }

      var here = self.angle;
      var velocity = 0;
      var a = g.hist[0];
      var b = g.hist[g.hist.length - 1];
      if (!cancelled && a && b && b.t > a.t && performance.now() - b.t < 60) {
        velocity = ((b.v - a.v) / (b.t - a.t)) * 1000;
      }
      var to = cancelled
        ? snap(g.base)
        : clamp(snap(here + velocity * FLING), snap(here) - 180, snap(here) + 180);
      self.settle(to, cancelled ? 0 : velocity);
    }

    root.addEventListener("pointerup", function (e) { release(e, false); });
    root.addEventListener("pointercancel", function (e) { release(e, true); });

    root.addEventListener("pointerenter", function (e) {
      if (e.pointerType === "touch") return;
      self.hovering = true;
      self.wake();
    });

    root.addEventListener("pointerleave", function () {
      self.hovering = false;
      if (!self.grip) self.rest();
      self.wake();
    });

    root.addEventListener("keydown", function (e) {
      if (e.key !== "Enter" && e.key !== " ") return;
      e.preventDefault();
      if (!e.repeat) self.flip(true);
    });

    /* 触屏上没有 hover，点一下也该有点反馈 */
    root.addEventListener("click", function (e) {
      if (e.detail === 0 && !self.grip) self.flip(true); /* 键盘触发的合成点击 */
    });
  };

  Card.prototype.rest = function () {
    this.tiltTo.x = 0;
    this.tiltTo.y = 0;
    this.sheen.x = 0;
    this.lift.x = 1;
    this.wake();
  };

  Card.prototype.flip = function (instant) {
    var base = snap(this.angle);
    this.settle(isBack(base) ? base - 180 : base + 180, 0, instant);
  };

  Card.prototype.settle = function (to, velocity, instant) {
    this.target = to;
    this.vel = velocity || 0;
    if (instant || reduce) {
      this.angle = to;
      this.vel = 0;
      this.render();
      this.syncA11y();
      return;
    }
    this.wake();
  };

  Card.prototype.syncA11y = function () {
    var back = isBack(snap(this.angle));
    if (back === this.flipped) return;
    this.flipped = back;
    this.root.setAttribute("aria-pressed", back ? "true" : "false");
    var front = this.root.querySelector(".flip-card__face--front");
    var rear = this.root.querySelector(".flip-card__face--back");
    if (front) {
      front.setAttribute("aria-hidden", back ? "true" : "false");
      if (back) front.setAttribute("inert", ""); else front.removeAttribute("inert");
    }
    if (rear) {
      rear.setAttribute("aria-hidden", back ? "false" : "true");
      if (back) rear.removeAttribute("inert"); else rear.setAttribute("inert", "");
    }
  };

  Card.prototype.render = function () {
    var deg = this.angle;
    var rad = (deg * Math.PI) / 180;
    var facing = Math.abs(Math.cos(rad));

    var transform = this.axis === "x"
      ? "perspective(" + this.perspective + "px) scale(" + this.lift.x.toFixed(3) + ") rotateY(" +
        this.tilt.y.toFixed(2) + "deg) rotateX(" + (deg + this.tilt.x).toFixed(2) + "deg)"
      : "perspective(" + this.perspective + "px) scale(" + this.lift.x.toFixed(3) + ") rotateX(" +
        this.tilt.x.toFixed(2) + "deg) rotateY(" + (deg + this.tilt.y).toFixed(2) + "deg)";

    this.rotor.style.transform = transform;

    if (this.shadow) {
      var spread = 0.08 + 0.92 * facing;
      var shade = 0.1 + 0.9 * facing * facing;
      this.shadow.style.transform = this.axis === "x"
        ? "scaleY(" + spread.toFixed(3) + ")"
        : "scaleX(" + spread.toFixed(3) + ")";
      this.shadow.style.opacity = shade.toFixed(3);
    }

    if (this.glare) {
      this.root.style.setProperty("--fc-gx", this.gx.toFixed(1) + "%");
      this.root.style.setProperty("--fc-gy", this.gy.toFixed(1) + "%");
      this.root.style.setProperty("--fc-sheen", this.sheen.x.toFixed(3));
    }

    this.syncA11y();
  };

  Card.prototype.wake = function () {
    if (this.raf) return;
    this.last = performance.now();
    this.raf = requestAnimationFrame(this.frame.bind(this));
  };

  Card.prototype.frame = function (now) {
    this.raf = 0;
    var dt = Math.min(0.05, Math.max(0.001, (now - this.last) / 1000));
    this.last = now;
    var moving = false;

    /* 主角度：弹簧收敛到目标（stiffness / damping 与原组件一致） */
    if (Math.abs(this.angle - this.target) > 0.02 || Math.abs(this.vel) > 0.02) {
      var a = -this.stiffness * (this.angle - this.target) - this.damping * this.vel;
      this.vel += a * dt;
      this.angle += this.vel * dt;
      if (Math.abs(this.angle - this.target) < 0.02 && Math.abs(this.vel) < 0.02) {
        this.angle = this.target;
        this.vel = 0;
      }
      moving = true;
    }

    if (!reduce) {
      /* 倾斜：k240 c24 m0.6 */
      var tx = this.tilt;
      var to = this.tiltTo;
      tx.vx += ((-240 * (tx.x - to.x) - 24 * tx.vx) / 0.6) * dt;
      tx.x += tx.vx * dt;
      tx.vy += ((-240 * (tx.y - to.y) - 24 * tx.vy) / 0.6) * dt;
      tx.y += tx.vy * dt;
      if (Math.abs(tx.x) > 0.01 || Math.abs(tx.vx) > 0.01 ||
          Math.abs(tx.y) > 0.01 || Math.abs(tx.vy) > 0.01) {
        moving = true;
      } else if (to.x === 0 && to.y === 0) {
        tx.x = 0; tx.y = 0; tx.vx = 0; tx.vy = 0;
      } else {
        moving = true;
      }

      /* 悬浮放大：k320 c26 */
      var lf = this.lift;
      var liftTo = this.hovering ? this.hoverScale : 1;
      lf.v += (-320 * (lf.x - liftTo) - 26 * lf.v) * dt;
      lf.x += lf.v * dt;
      if (Math.abs(lf.x - liftTo) > 0.001 || Math.abs(lf.v) > 0.01) moving = true;
      else { lf.x = liftTo; lf.v = 0; }

      /* 眩光：拖动时关掉，其余跟着悬停 */
      var sh = this.sheen;
      var sheenTo = this.hovering && !this.grip && this.tiltMax ? 1 : 0;
      sh.v += (-320 * (sh.x - sheenTo) - 26 * sh.v) * dt;
      sh.x += sh.v * dt;
      if (Math.abs(sh.x - sheenTo) > 0.002 || Math.abs(sh.v) > 0.01) moving = true;
      else { sh.x = sheenTo; sh.v = 0; }
    }

    this.render();

    if (moving && !this.raf) {
      this.last = performance.now();
      this.raf = requestAnimationFrame(this.frame.bind(this));
    }
  };

  function init() {
    var list = document.querySelectorAll(".flip-card[data-flip]");
    for (var i = 0; i < list.length; i++) {
      if (list[i].__flipCard) continue;
      list[i].__flipCard = new Card(list[i]);
      cards.push(list[i].__flipCard);
    }
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }

  window.YzFlipCard = { init: init, cards: cards };
})();
