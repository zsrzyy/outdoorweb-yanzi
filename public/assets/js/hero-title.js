/* ============================================================
   燕子户外 · 大标题指针效果（HeroTitle）
   ------------------------------------------------------------
   把站上真正的大标题（h1）做成 tech.html 演示里的那套交互：
   指针扫到哪个字，哪个字就从实心变成虚线矢量轮廓，带选择框、
   四角小方块、沿框流动的小点、尺寸标签，还能拖动、点击弹跳。

   为什么另写一份、不直接套 tech-text.js：
   - 标题是**真实 h1**，文字要留在 DOM 里（可选中、能被搜索引擎读），
     所以不替换内容，只在上面盖一层 canvas，原文设成透明占位。
   - 标题是多行的（作者用 <br> 断行），逐行排版、逐行对齐。
   - <em> 里的字是品牌橙，canvas 按字取色，不用额外传参。

   行为与 @react-bits/TechText 对齐：
   - 虚线轮廓 = strokeText 描粗后用 destination-out 挖空内部，只剩外框
     （额外多描一圈暗底，照片背景上才看得清）
   - 320 的弹簧回位，bounce 控制过冲
   - 点击弹起，向邻居按 0.62 衰减传递
   - 小点沿框周长分布、按各自周期闪烁，另有两束沿周长流动

   用法：
     <h1 data-tech-title><em>山</em>不会走向你，<br>但你可以走向<em>山</em>。</h1>
   ============================================================ */
(function () {
  "use strict";

  if (window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
    return; /* 尊重减弱动效：不接管，标题保持普通文字 */
  }

  var DASH = [4, 2];
  var STROKE = 1.5;
  var REACH = 46;        /* 指针离字多近算「指到」，够宽才不会有按不到的字 */
  var SPRING = 320;
  var BOUNCE = 0.4;
  var KICK_DECAY = 0.62;
  var LABEL_FONT = '10px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';

  /* ---------- 小工具 ---------- */
  function noise() {
    var h = 2166136261;
    for (var i = 0; i < arguments.length; i++) {
      h = Math.imul(h ^ (arguments[i] | 0), 16777619);
      h ^= h >>> 13;
      h = Math.imul(h, 0x5bd1e995);
      h ^= h >>> 15;
    }
    return (h >>> 0) / 4294967296;
  }

  function approach(cur, target, dt, seconds) {
    return cur + (target - cur) * (1 - Math.exp(-dt / seconds));
  }

  function signed(v) {
    return v > 0 ? "+" + v : v < 0 ? "−" + -v : "0";
  }

  /* ---------- 读取 h1 结构：逐字取色，<br> 断行 ---------- */
  function readMarkup(h1) {
    var lines = [[]];
    var accentColor = null;

    function walk(node, accent) {
      if (node.nodeType === 3) {
        var s = node.nodeValue.replace(/\s+/g, " ");
        for (var i = 0; i < s.length; i++) lines[lines.length - 1].push({ ch: s.charAt(i), accent: accent });
        return;
      }
      if (node.nodeType !== 1) return;
      if (node.tagName === "BR") { lines.push([]); return; }
      var isEm = node.tagName === "EM" || node.tagName === "STRONG";
      if (isEm && !accentColor) accentColor = getComputedStyle(node).color;
      for (var k = 0; k < node.childNodes.length; k++) walk(node.childNodes[k], accent || isEm);
    }

    for (var i = 0; i < h1.childNodes.length; i++) walk(h1.childNodes[i], false);

    lines = lines.map(function (line) {
      while (line.length && line[0].ch === " ") line.shift();
      while (line.length && line[line.length - 1].ch === " ") line.pop();
      return line;
    }).filter(function (line) { return line.length > 0; });

    return { lines: lines, accentColor: accentColor };
  }

  function mount(h1) {
    var data = readMarkup(h1);
    if (!data.lines.length) return;

    var cs = getComputedStyle(h1);
    var naturalSize = parseFloat(cs.fontSize) || 48;
    var family = cs.fontFamily;
    var weight = cs.fontWeight;
    var spacing = 0.01;              /* 与 CSS letter-spacing: 0.01em 一致 */
    var ink = cs.color;
    var accent = data.accentColor || cs.color;
    var align = cs.textAlign === "center" ? "center" : "left";

    var canvas = document.createElement("canvas");
    canvas.className = "yz-hero-canvas";
    canvas.setAttribute("aria-hidden", "true");
    h1.appendChild(canvas);
    var ctx = canvas.getContext("2d");
    if (!ctx) { canvas.remove(); return; }

    var probe = document.createElement("canvas").getContext("2d");
    var W = 1, H = 1, originY = 0, dpr = 1, size = naturalSize, lineH = naturalSize * 1.14;
    var glyphs = [];
    var dragging = -1;
    var grab = { x: 0, y: 0 };
    var kicks = [];
    var cursor = "";
    var pointer = { x: 0, y: 0, on: false };
    var focus = -1;
    var frame = { x1: 0, y1: 0, x2: 0, y2: 0, alpha: 0, i: -1 };
    var press = { x: 0, y: 0, t: 0, i: -1 };
    var clock = 0, pulse = 0, raf = 0, last = 0, tickCount = 0;

    function setFont(c, px) {
      c.font = weight + " " + px + "px " + family;
      if ("letterSpacing" in c) c.letterSpacing = spacing * px + "px";
      c.textAlign = "left";
      c.textBaseline = "alphabetic";
    }

    /* ---------- 离屏字形：实心 / 空心虚线 ---------- */
    function spriteFor(ch, box, dashed, color) {
      var pad = Math.ceil(STROKE * 2 + 5);
      var left = box.x1 - pad;
      var top = box.y1 - pad;
      var w = Math.max(1, box.x2 - box.x1 + pad * 2);
      var h = Math.max(1, box.y2 - box.y1 + pad * 2);

      var img = document.createElement("canvas");
      img.width = Math.ceil(w * dpr);
      img.height = Math.ceil(h * dpr);
      var c = img.getContext("2d");
      if (!c) return { img: img, left: left, top: top };

      c.setTransform(dpr, 0, 0, dpr, -left * dpr, -top * dpr);
      setFont(c, size);
      c.fillStyle = color;
      c.strokeStyle = color;

      if (dashed) {
        c.lineJoin = "round";
        c.lineCap = "butt";
        c.setLineDash([DASH[0], DASH[1]]);
        /* 先描一圈暗底：照片有亮有暗，纯亮虚线落在雪面上会消失 */
        c.lineWidth = STROKE * 2;
        c.strokeStyle = color;
        c.strokeText(ch, box.x, box.baseline);
        c.setLineDash([]);
        /* 描完把字形内部挖掉，只剩一圈外轮廓 */
        c.globalCompositeOperation = "destination-out";
        c.fillStyle = "#000000";
        c.fillText(ch, box.x, box.baseline);
        c.globalCompositeOperation = "source-over";
      } else {
        c.fillText(ch, box.x, box.baseline);
      }

      return { img: img, left: left, top: top };
    }

    /* 注意：绘制时上下文已经按 dpr 缩放过一层，
       这里必须用 CSS 尺寸贴图，不能再乘一次 dpr（否则高分屏会放大一倍） */
    function blit(c, art, dx, dy) {
      c.drawImage(
        art.img,
        art.left + (dx || 0),
        art.top + (dy || 0),
        art.img.width / dpr,
        art.img.height / dpr
      );
    }

    /* 虚线单独包一层柔影：照片有亮有暗，纯亮虚线落在雪面上会消失 */
    function blitDash(c, art, dx, dy, alpha) {
      c.save();
      c.shadowColor = "rgba(6, 10, 8, 0.75)";
      c.shadowBlur = 5;
      c.shadowOffsetY = 0.5;
      c.globalAlpha = alpha;
      blit(c, art, dx, dy);
      c.restore();
    }

    /* ---------- 排版 ---------- */
    function layout() {
      h1.style.fontSize = "";                       /* 先交还给 CSS 的 clamp */
      var base = parseFloat(getComputedStyle(h1).fontSize) || naturalSize;

      var rect = h1.getBoundingClientRect();
      W = Math.max(1, Math.round(rect.width));
      dpr = Math.min(window.devicePixelRatio || 1, 2);

      setFont(probe, base);
      var widest = 0;
      data.lines.forEach(function (line) {
        var text = line.map(function (c) { return c.ch; }).join("");
        widest = Math.max(widest, probe.measureText(text).width);
      });

      var fit = widest > W * 0.995 ? (W * 0.995) / widest : 1;
      size = Math.max(18, Math.floor(base * fit));
      h1.style.fontSize = size + "px";

      lineH = size * 1.14;

      var old = glyphs;
      glyphs = [];

      data.lines.forEach(function (line, li) {
        var text = line.map(function (c) { return c.ch; }).join("");
        setFont(probe, size);
        var total = probe.measureText(text).width;
        var startX = align === "center" ? (W - total) / 2 : 0;

        var m = probe.measureText(text);
        var asc = m.actualBoundingBoxAscent || size * 0.88;
        var desc = m.actualBoundingBoxDescent || size * 0.12;
        var baseline = li * lineH + (lineH - (asc + desc)) / 2 + asc;

        var prefix = "";
        line.forEach(function (item) {
          prefix += item.ch;
          var own = probe.measureText(item.ch);
          var x = startX + probe.measureText(prefix).width - own.width;
          var box = {
            x: x,
            baseline: baseline,
            x1: x - (own.actualBoundingBoxLeft || 0),
            x2: x + (own.actualBoundingBoxRight || own.width),
            y1: baseline - (own.actualBoundingBoxAscent || size * 0.88),
            y2: baseline + (own.actualBoundingBoxDescent || 0)
          };
          if (item.ch === " ") return;

          var color = item.accent ? accent : ink;
          var kept = old[glyphs.length];
          var same = kept && kept.ch === item.ch;
          glyphs.push({
            ch: item.ch,
            line: li,
            accent: item.accent,
            color: color,
            box: box,
            offset: same ? kept.offset : { x: 0, y: 0 },
            velocity: same ? kept.velocity : { x: 0, y: 0 },
            t: same ? kept.t : 0,
            fill: spriteFor(item.ch, box, false, color),
            dash: spriteFor(item.ch, box, true, color)
          });
        });
      });

      if (dragging >= glyphs.length) dragging = -1;
      frame.i = -1;

      /* 画布按「墨迹范围」铺，而不是按行高：
         标题 line-height 只有 1.14，字的下缘本来就在行框之外，
         照行高铺 canvas 会把最后一行的底切掉。 */
      var minY = Infinity, maxY = -Infinity;
      for (var gi = 0; gi < glyphs.length; gi++) {
        if (glyphs[gi].box.y1 < minY) minY = glyphs[gi].box.y1;
        if (glyphs[gi].box.y2 > maxY) maxY = glyphs[gi].box.y2;
      }
      if (!isFinite(minY)) { minY = 0; maxY = lineH; }

      originY = Math.floor(minY) - 26;            /* 上边留给第一行的标签 */
      H = Math.ceil(maxY) + 22;                   /* 下边留给最后一行的标签 */
      var boxH = Math.round(h1.getBoundingClientRect().height);
      if (boxH + Math.min(0, originY) > H) H = boxH + Math.min(0, originY);

      canvas.style.top = originY + "px";
      canvas.style.height = (H - originY) + "px";
      canvas.width = Math.round(W * dpr);
      canvas.height = Math.round((H - originY) * dpr);
    }

    /* ---------- 命中：沿这一行找最近的字 ---------- */
    function glyphAt(x, y) {
      var best = -1, bestD = Infinity;
      for (var i = 0; i < glyphs.length; i++) {
        var g = glyphs[i], b = g.box;
        var cx1 = b.x1 + g.offset.x, cx2 = b.x2 + g.offset.x;
        var cy1 = b.y1 + g.offset.y, cy2 = b.y2 + g.offset.y;
        /* 竖直方向放宽到半行高，行与行之间不会互相抢 */
        if (y < cy1 - lineH * 0.5 || y > cy2 + lineH * 0.5) continue;
        var d = x < cx1 ? cx1 - x : x > cx2 ? x - cx2 : 0;
        if (d < bestD) { bestD = d; best = i; }
      }
      return bestD <= REACH ? best : -1;
    }

    /* ---------- 小点：沿框周长分布 ---------- */
    function perimeterPoint(distance, w, h) {
      var p = 2 * (w + h);
      var d = ((distance % p) + p) % p;
      if (d < w) return [frame.x1 + d, frame.y1, 0, -1];
      d -= w;
      if (d < h) return [frame.x2, frame.y1 + d, 1, 0];
      d -= h;
      if (d < w) return [frame.x2 - d, frame.y2, 0, 1];
      d -= w;
      return [frame.x1, frame.y2 - d, -1, 0];
    }

    function drawSpecks(a, color) {
      var w = frame.x2 - frame.x1;
      var h = frame.y2 - frame.y1;
      if (w < 2 || h < 2) return;
      var per = 2 * (w + h);
      var seed = frame.i + 1;

      ctx.fillStyle = color;
      ctx.strokeStyle = color;

      for (var k = 0; k < 14; k++) {
        var period = 0.5 + noise(seed, k, 11) * 1.2;
        var t = pulse / period + noise(seed, k, 17);
        var cycle = Math.floor(t);
        var life = t - cycle;
        if (life > 0.7) continue;
        var pt = perimeterPoint(noise(seed, k, cycle) * per, w, h);
        var pick = noise(seed, k, cycle, 2);
        var s = pick < 0.46 ? 2 : pick < 0.7 ? 3 : pick < 0.84 ? 5 : pick < 0.94 ? 8 : 11;
        var large = s >= 8;
        var out = (large ? 9 : 4) + Math.floor(noise(seed, k, cycle, 1) * 5) * 3;
        var x = frame.x1 + Math.round((pt[0] + pt[2] * out - frame.x1) / 3) * 3;
        var y = frame.y1 + Math.round((pt[1] + pt[3] * out - frame.y1) / 3) * 3;
        var tone = noise(seed, k, cycle, 3);
        var blink = life < 0.06 || (life > 0.32 && life < 0.36) ? 0.35 : 1;
        ctx.globalAlpha = a * (large ? 0.3 + 0.4 * tone : 0.3 + 0.6 * tone) * blink;
        var left = Math.round(x - s / 2), top = Math.round(y - s / 2);
        if (tone < 0.26 || (large && tone < 0.78)) {
          ctx.strokeRect(left + 0.5, top + 0.5, s, s);
          if (large && tone > 0.5) ctx.fillRect(Math.round(x) - 1, Math.round(y) - 1, 2, 2);
        } else {
          ctx.fillRect(left, top, s, s);
        }
      }

      /* 两束沿周长流动的点 */
      for (var j = 0; j < 2; j++) {
        var head = (pulse * 0.42 + j * 0.5) * per;
        for (var i = 0; i < 4; i++) {
          var p2 = perimeterPoint(head - i * 6, w, h);
          var s2 = i === 0 ? 3 : 2;
          ctx.globalAlpha = a * [0.95, 0.55, 0.32, 0.16][i];
          ctx.fillRect(Math.round(p2[0] - s2 / 2), Math.round(p2[1] - s2 / 2), s2, s2);
        }
      }
      ctx.globalAlpha = 1;
    }

    function drawFrame(g2, a) {
      var x1 = frame.x1, y1 = frame.y1, x2 = frame.x2, y2 = frame.y2;
      /* 橙色字配橙色框会糊成一片，这时改用米白 */
      var chrome = g2.accent ? ink : accent;

      ctx.strokeStyle = chrome;
      ctx.fillStyle = chrome;
      ctx.lineWidth = 1;

      /* 拖动时画一条从原位到现位的引线 */
      var moved = Math.hypot(g2.offset.x, g2.offset.y);
      if (moved > 1) {
        var hx = (g2.box.x1 + g2.box.x2) / 2;
        var hy = (g2.box.y1 + g2.box.y2) / 2;
        ctx.beginPath();
        ctx.moveTo(hx, hy);
        ctx.lineTo(hx + g2.offset.x, hy + g2.offset.y);
        ctx.setLineDash([3, 4]);
        ctx.globalAlpha = 0.45 * a;
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.globalAlpha = 0.7 * a;
        ctx.fillRect(Math.round(hx) - 2, Math.round(hy) - 2, 4, 4);
      }

      ctx.beginPath();
      ctx.rect(Math.round(x1) + 0.5, Math.round(y1) + 0.5, Math.round(x2 - x1), Math.round(y2 - y1));
      ctx.globalAlpha = 0.55 * a;
      ctx.stroke();

      ctx.beginPath();
      [[x1, y1], [x2, y1], [x2, y2], [x1, y2]].forEach(function (p) {
        ctx.rect(Math.round(p[0]) - 2, Math.round(p[1]) - 2, 5, 5);
      });
      ctx.globalAlpha = 0.95 * a;
      ctx.fill();

      drawSpecks(a, chrome);

      ctx.font = LABEL_FONT;
      var label = moved > 1
        ? signed(Math.round(g2.offset.x)) + ", " + signed(Math.round(-g2.offset.y))
        : g2.ch + "  " + Math.round(g2.box.x2 - g2.box.x1) + " × " + Math.round(g2.box.y2 - g2.box.y1);
      var tw = ctx.measureText(label).width;

      /* 标签位置按「字的墨迹框」算，不按选择框算 —— 框比字大一圈，
         拿框去算会把本来放得下的位置判成放不下。 */
      var gx1 = g2.box.x1 + g2.offset.x;
      var gy1 = g2.box.y1 + g2.offset.y;
      var gy2 = g2.box.y2 + g2.offset.y;
      var isLast = g2.line === data.lines.length - 1;
      var tx = Math.round(gx1);
      /* 上/下都贴着选择框边缘放，别压到框线 */
      var ty = isLast ? Math.round(y2) + 12 : Math.round(y1) - 14;
      if (ty < originY) ty = Math.round(y2) + 12;              /* 上方放不下就放下方 */
      if (ty + 13 > H) ty = Math.max(originY + 1, Math.round(y1) - 14);
      if (ty + 13 > H && x2 + 12 + tw < W) { tx = Math.round(x2) + 12; ty = Math.round(y1) + 1; }
      /* 深色底衬：标签难免落在文字密集处，垫一层才不会和正文糊在一起 */
      ctx.globalAlpha = 0.78 * a;
      ctx.fillStyle = "rgba(8, 12, 10, 0.8)";
      ctx.fillRect(tx - 3, ty - 1, Math.round(tw) + 6, 12);
      ctx.globalAlpha = 0.95 * a;
      ctx.fillStyle = chrome;
      ctx.textAlign = "left";
      ctx.textBaseline = "top";
      ctx.fillText(label, tx, ty);

      ctx.globalAlpha = 1;
      ctx.textAlign = "left";
      ctx.textBaseline = "alphabetic";
    }

    /* ---------- 主绘制 ---------- */
    function draw() {
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      ctx.setTransform(dpr, 0, 0, dpr, 0, -originY * dpr);

      /* 被拖走的字留一层虚线残影 */
      for (var i = 0; i < glyphs.length; i++) {
        var g = glyphs[i];
        var moved = Math.hypot(g.offset.x, g.offset.y);
        if (moved > 1) {
          blitDash(ctx, g.dash, g.offset.x, g.offset.y, Math.min(1, moved / 24) * 0.45);
        }
      }
      ctx.globalAlpha = 1;

      for (var j = 0; j < glyphs.length; j++) {
        var gl = glyphs[j];
        if (gl.t < 0.999) {
          ctx.globalAlpha = 1 - gl.t;
          blit(ctx, gl.fill, gl.offset.x, gl.offset.y);
        }
        if (gl.t > 0.001) {
          blitDash(ctx, gl.dash, gl.offset.x, gl.offset.y, gl.t);
        }
      }
      ctx.globalAlpha = 1;

      if (frame.alpha > 0.01 && frame.i >= 0 && glyphs[frame.i]) {
        drawFrame(glyphs[frame.i], frame.alpha);
      }
    }

    /* ---------- 点击弹跳：自己跳，邻居按衰减跟着跳 ---------- */
    function kick(index) {
      var strength = size * 9;
      kicks.push({ i: index, at: pulse, v: strength });
      for (var d = 1; d < glyphs.length; d++) {
        var v = strength * Math.pow(KICK_DECAY, d);
        if (v < 26) break;
        for (var s = 0; s < 2; s++) {
          var j = s === 0 ? index - d : index + d;
          if (j >= 0 && j < glyphs.length) kicks.push({ i: j, at: pulse + d * 0.055, v: v });
        }
      }
      wake();
    }

    /* ---------- 动画循环 ---------- */
    function tick(now) {
      raf = 0;
      tickCount++;
      var dt = Math.min(0.05, Math.max(0.001, (now - last) / 1000));
      last = now;
      clock += dt;
      pulse += dt;

      var damping = 2 * Math.sqrt(SPRING) * (1 - BOUNCE * 0.96);
      focus = dragging >= 0 ? dragging : (pointer.on ? glyphAt(pointer.x, pointer.y) : -1);

      /* 弹跳冲量 */
      for (var k = kicks.length - 1; k >= 0; k--) {
        if (kicks[k].at > pulse) continue;
        var kg = glyphs[kicks[k].i];
        if (kg) kg.velocity.y -= kicks[k].v;
        kicks.splice(k, 1);
      }

      var moving = false;

      for (var i = 0; i < glyphs.length; i++) {
        var g = glyphs[i];

        if (i === dragging) {
          g.offset.x = approach(g.offset.x, pointer.x - grab.x, dt, 0.03);
          g.offset.y = approach(g.offset.y, pointer.y - grab.y, dt, 0.03);
          g.velocity.x = 0;
          g.velocity.y = 0;
          moving = true;
        } else if (Math.abs(g.offset.x) > 0.05 || Math.abs(g.offset.y) > 0.05 ||
                   Math.hypot(g.velocity.x, g.velocity.y) > 0.5) {
          g.velocity.x += (-SPRING * g.offset.x - damping * g.velocity.x) * dt;
          g.velocity.y += (-SPRING * g.offset.y - damping * g.velocity.y) * dt;
          g.offset.x += g.velocity.x * dt;
          g.offset.y += g.velocity.y * dt;
          moving = true;
        } else {
          g.offset.x = 0; g.offset.y = 0;
          g.velocity.x = 0; g.velocity.y = 0;
        }

        var want = i === focus ? 1 : 0;
        g.t += (want - g.t) * (want > g.t ? 0.3 : 0.2);
        if (Math.abs(want - g.t) < 0.004) g.t = want;
        if (g.t !== want) moving = true;
      }

      /* 选择框跟字走 */
      if (focus >= 0) {
        var fg = glyphs[focus];
        /* 像「一」这种扁字，墨迹框只有几像素高，框会压成一条线；
           给一个最小尺寸，看起来才像设计软件的选择框 */
        var cx = (fg.box.x1 + fg.box.x2) / 2 + fg.offset.x;
        var cy = (fg.box.y1 + fg.box.y2) / 2 + fg.offset.y;
        var hw = Math.max((fg.box.x2 - fg.box.x1) / 2 + 8, size * 0.34);
        var hh = Math.max((fg.box.y2 - fg.box.y1) / 2 + 8, size * 0.44);
        /* 夹在画布内：第一行贴着上沿时，上边和两个上角不该被裁掉 */
        var nx1 = Math.max(1.5, cx - hw);
        var ny1 = Math.max(originY + 1.5, cy - hh);
        var nx2 = Math.min(W - 1.5, cx + hw);
        var ny2 = Math.min(H - 1.5, cy + hh);
        if (frame.i !== focus || frame.alpha < 0.05) {
          frame.x1 = nx1; frame.y1 = ny1; frame.x2 = nx2; frame.y2 = ny2;
        }
        var glm = focus === dragging ? 0.02 : 0.08;
        frame.x1 = approach(frame.x1, nx1, dt, glm);
        frame.y1 = approach(frame.y1, ny1, dt, glm);
        frame.x2 = approach(frame.x2, nx2, dt, glm);
        frame.y2 = approach(frame.y2, ny2, dt, glm);
        frame.i = focus;
      }
      var fa = focus >= 0 ? 1 : 0;
      frame.alpha = approach(frame.alpha, fa, dt, 0.1);
      if (Math.abs(frame.alpha - fa) < 0.01) frame.alpha = fa;
      if (frame.alpha !== fa) moving = true;

      /* 光标 */
      var hovering = focus >= 0 && pointer.on;
      var next = dragging >= 0 ? "grabbing" : hovering ? "grab" : "";
      if (next !== cursor) { cursor = next; h1.style.cursor = next; }

      draw();

      if ((moving || focus >= 0) && raf === 0) {
        last = performance.now();
        raf = requestAnimationFrame(tick);
      }
    }

    function wake() {
      if (raf) return;
      last = performance.now();
      raf = requestAnimationFrame(tick);
    }

    function locate(e) {
      var r = h1.getBoundingClientRect();
      pointer.x = e.clientX - r.left;
      pointer.y = e.clientY - r.top;
    }

    h1.addEventListener("pointermove", function (e) {
      locate(e);
      pointer.on = e.pointerType !== "touch";
      wake();
    }, { passive: true });

    h1.addEventListener("pointerenter", function (e) {
      locate(e);
      pointer.on = e.pointerType !== "touch";
      wake();
    }, { passive: true });

    h1.addEventListener("pointerdown", function (e) {
      locate(e);
      pointer.on = true;
      press.x = pointer.x;
      press.y = pointer.y;
      press.t = performance.now();
      press.i = glyphAt(pointer.x, pointer.y);
      if (press.i >= 0 && (e.pointerType !== "mouse" || e.button === 0)) {
        dragging = press.i;
        grab.x = pointer.x - glyphs[dragging].offset.x;
        grab.y = pointer.y - glyphs[dragging].offset.y;
        try { h1.setPointerCapture(e.pointerId); } catch (err) { /* 老浏览器忽略 */ }
      }
      wake();
    }, { passive: true });

    function release(e) {
      if (dragging >= 0) {
        var was = dragging;
        dragging = -1;
        try { h1.releasePointerCapture(e.pointerId); } catch (err) { /* 老浏览器忽略 */ }
        if (e.type === "pointerup" &&
            press.i === was &&
            performance.now() - press.t < 450 &&
            Math.hypot(pointer.x - press.x, pointer.y - press.y) < 6) {
          kick(was);
        }
      }
      press.i = -1;
      wake();
    }

    h1.addEventListener("pointerup", release, { passive: true });
    h1.addEventListener("pointercancel", release, { passive: true });

    h1.addEventListener("pointerleave", function () {
      if (dragging >= 0) return;
      pointer.on = false;
      wake();
    }, { passive: true });

    var ro = new ResizeObserver(function () { layout(); wake(); });
    ro.observe(h1);
    window.addEventListener("resize", function () { layout(); wake(); }, { passive: true });
    if (document.fonts) document.fonts.ready.then(function () { layout(); wake(); });

    layout();
    h1.classList.add("yz-hero");
    draw();

    /* 调试用：控制台里能查当前命中的字与排版结果 */
    h1.__yzState = function () {
      return {
        focus: focus,
        dragging: dragging,
        ticks: tickCount,
        px: Math.round(pointer.x),
        py: Math.round(pointer.y),
        on: pointer.on,
        size: size,
        lines: data.lines.length,
        originY: originY,
        bottom: H,
        canvas: [W, H - originY],
        glyphs: glyphs.map(function (g) {
          return {
            ch: g.ch,
            t: +g.t.toFixed(2),
            ox: Math.round(g.offset.x),
            oy: Math.round(g.offset.y),
            x1: Math.round(g.box.x1),
            x2: Math.round(g.box.x2),
            y1: Math.round(g.box.y1),
            y2: Math.round(g.box.y2),
            line: g.line
          };
        })
      };
    };
    h1.__yzHit = function (x, y) { return glyphAt(x, y); };
  }

  function boot() {
    var list = document.querySelectorAll("h1[data-tech-title]");
    for (var i = 0; i < list.length; i++) {
      if (list[i].dataset.yzHero) continue;
      mount(list[i]);
      list[i].dataset.yzHero = "on";
    }
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", boot);
  } else {
    boot();
  }

  window.YzHeroTitle = { refresh: boot };
})();
