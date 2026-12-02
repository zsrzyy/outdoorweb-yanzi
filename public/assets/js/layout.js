/* 燕子户外 · 公共布局组件（E1）：导航栏与页脚统一注入，改菜单只改这一处
   用法：页面里放 <div id="yz-nav"></div><script>YzLayout.nav()</script>
              和 <div id="yz-foot"></div><script>YzLayout.foot()</script>
   依赖顺序：本文件需在两段注入脚本之前加载 */
(function () {
  "use strict";

  /* 双击 HTML 用 file:// 打开时，接口/舆图都会失效（网络错误、404）。
     这里自动探测本地服务器并跳转；服务器没起就给一条提示，不让用户摸不着头脑。 */
  if (location.protocol === "file:") {
    var target = "http://localhost:3000" + (location.pathname.replace(/^.*?\/public(?=\/)/i, "") || "/index.html") + location.search;
    var settled = false;
    var tipTimer = setTimeout(function () { if (!settled) { settled = true; fileTip("本地服务器没启动：先在 server 目录运行 node index.js，再打开 http://localhost:3000"); } }, 2000);
    fetch("http://localhost:3000/", { mode: "no-cors", cache: "no-store" }).then(function () {
      if (settled) return;
      settled = true; clearTimeout(tipTimer);
      location.replace(target);
    }).catch(function () {
      if (settled) return;
      settled = true; clearTimeout(tipTimer);
      fileTip("本地服务器没启动：先在 server 目录运行 node index.js，再打开 http://localhost:3000");
    });
    function fileTip(msg) {
      var show = function () {
        var d = document.createElement("div");
        d.style.cssText = "position:fixed;left:50%;top:16px;transform:translateX(-50%);z-index:2147483647;background:#1A231E;color:#ECE7DC;border:1px solid rgba(236,231,220,.22);border-radius:10px;padding:12px 18px;font:13px/1.65 system-ui,'PingFang SC','Microsoft YaHei',sans-serif;max-width:88vw;box-shadow:0 8px 24px rgba(0,0,0,.3)";
        d.textContent = msg;
        if (document.body) document.body.appendChild(d);
      };
      if (document.body) show(); else document.addEventListener("DOMContentLoaded", show);
    }
  }

  var PAGES = [
    { file: "index.html", label: "主页" },
    { file: "routes.html", label: "路线" },
    { file: "story.html", label: "历程" },
    { file: "wall.html", label: "留言墙" },
    { file: "buddies.html", label: "找搭子" },
    { file: "map.html", label: "山河舆图" }
  ];

  function currentPage() {
    var p = location.pathname.split("/").pop() || "index.html";
    if (location.pathname.endsWith("/")) p = "index.html";
    return p;
  }

  function nav() {
    var host = document.getElementById("yz-nav");
    if (!host) return;
    var cur = currentPage();
    var links = PAGES.map(function (p) {
      return p.file === cur
        ? '<a href="' + p.file + '" aria-current="page">' + p.label + "</a>"
        : '<a href="' + p.file + '">' + p.label + "</a>";
    }).join("\n      ");
    host.outerHTML =
      '<header class="nav">\n' +
      '  <div class="nav-inner">\n' +
      '    <a class="brand" href="index.html" aria-label="燕子户外 首页">\n' +
      '      <svg viewBox="0 0 32 32" fill="none" aria-hidden="true"><path d="M2 12 C9 14,14 13,19 7 C17 13,19 17,25 18 C19 19,15 21,12 27 C13 21,10 16,2 12 Z" fill="#E8703A"/></svg>\n' +
      '      <span class="cn">燕子户外</span>\n' +
      '      <span class="en">Yanzi Outdoor</span>\n' +
      "    </a>\n" +
      '    <nav class="nav-links" aria-label="主导航">\n      ' + links + "\n" +
      '      <a class="nav-cta" href="agent.html">AI 行程助手</a>\n' +
      "    </nav>\n" +
      '    <button class="menu-btn" aria-label="打开菜单" aria-expanded="false">☰</button>\n' +
      "  </div>\n" +
      "</header>";
  }

  /* D10：页脚「车票查询 / 天气预报」带预设问题直达 AI 对应功能（问题走 data-ask，不进 URL） */
  function foot() {
    var host = document.getElementById("yz-foot");
    if (!host) return;
    host.outerHTML =
      "<footer>\n" +
      '  <div class="wrap">\n' +
      '    <div class="foot-grid">\n' +
      '      <div class="foot-brand">\n' +
      '        <div class="cn">燕子户外</div>\n' +
      '        <div class="en">Yanzi Outdoor</div>\n' +
      "        <p>把周末还给山野。路线、装备、车票与天气，出发前在这里一次备齐。</p>\n" +
      "      </div>\n" +
      '      <div class="foot-col">\n' +
      "        <h5>探索</h5>\n" +
      '        <a href="routes.html">路线推荐</a>\n' +
      '        <a href="map.html">山河舆图 · 旅游地图</a>\n' +
      '        <a href="story.html">徒步的历程</a>\n' +
      '        <a href="wall.html">留言墙</a>\n' +
      '        <a href="buddies.html">找搭子</a>\n' +
      "      </div>\n" +
      '      <div class="foot-col">\n' +
      "        <h5>出发</h5>\n" +
      '        <a href="agent.html">AI 行程助手</a>\n' +
      '        <a href="agent.html" data-ask="帮我查一下火车票">车票查询</a>\n' +
      '        <a href="agent.html" data-ask="帮我查一下天气预报">天气预报</a>\n' +
      "      </div>\n" +
      "    </div>\n" +
      '    <div class="foot-base">\n' +
      '      <span>© <span data-year>2026</span> 燕子户外 · 山高路远，安全回家</span>\n' +
      "      <span>车次与天气数据来自 12306 与和风天气，仅供参考</span>\n" +
      "    </div>\n" +
      "  </div>\n" +
      "</footer>";
  }

  window.YzLayout = { nav: nav, foot: foot };

  /* 全站等高线氛围场：流动波浪线 + 橙色闭合圈（纯装饰，z-index:-1 在内容之下，呼吸明暗） */
  function injectTopo() {
    if (document.getElementById("siteTopo") || !document.body) return;
    var d = document.createElement("div");
    d.id = "siteTopo";
    d.setAttribute("aria-hidden", "true");
    d.innerHTML =
      '<svg width="100%" height="100%" viewBox="0 0 1440 900" preserveAspectRatio="xMidYMid slice" fill="none" xmlns="http://www.w3.org/2000/svg">' +
      '<path d="M-40 150 C160 90 300 210 480 150 S820 80 1000 150 S1320 220 1480 140" stroke="#E8703A" stroke-opacity=".09" stroke-width="1.3"/>' +
      '<path d="M-40 250 C180 200 340 320 540 260 S900 190 1080 260 S1360 320 1480 250" stroke="#E8703A" stroke-opacity=".07" stroke-width="1.3"/>' +
      '<path d="M-40 360 C200 320 380 430 600 370 S980 300 1160 370 S1380 430 1480 360" stroke="#C9BFA8" stroke-opacity=".06" stroke-width="1.3"/>' +
      '<path d="M-40 480 C220 440 420 550 660 490 S1040 420 1220 490 S1400 550 1480 480" stroke="#E8703A" stroke-opacity=".05" stroke-width="1.3"/>' +
      '<path d="M-40 620 C240 580 460 690 720 630 S1100 560 1280 630 S1420 690 1480 620" stroke="#C9BFA8" stroke-opacity=".045" stroke-width="1.3"/>' +
      '<path d="M-40 760 C260 720 480 830 760 770 S1180 700 1480 760" stroke="#E8703A" stroke-opacity=".06" stroke-width="1.3"/>' +
      '<path d="M1120 120 c50 -26 112 -10 122 34 c10 46 -52 78 -112 66 c-52 -11 -66 -84 -10 -100z" stroke="#E8703A" stroke-opacity=".14" stroke-width="1.4"/>' +
      '<path d="M1060 170 c-16 40 10 84 56 92" stroke="#E8703A" stroke-opacity=".08" stroke-width="1.3"/>' +
      '<path d="M1010 90 c-30 8 -52 34 -50 62" stroke="#E8703A" stroke-opacity=".05" stroke-width="1.2"/>' +
      '<path d="M240 700 c40 -20 92 -6 100 32 c8 40 -44 66 -96 56 c-46 -9 -58 -68 -4 -88z" stroke="#E8703A" stroke-opacity=".1" stroke-width="1.4"/>' +
      '<path d="M190 740 c-14 26 4 56 34 64" stroke="#E8703A" stroke-opacity=".06" stroke-width="1.2"/>' +
      "</svg>";
    document.body.appendChild(d);
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", injectTopo);
  else injectTopo();

  /* D11：AI 预设问题不进 URL —— 链接写 href="agent.html" + data-ask="问题"，
     问题文本走 sessionStorage，点击/回车由 JS 导航到干净的 agent.html。
     href 保留真实地址：SEO 可抓取、右键"在新标签打开"与中键点击都能正常工作。 */
  function collectAsk(el) {
    if (el.dataset.ask) return el.dataset.ask;
    try {
      var q = new URLSearchParams(el.search).get("ask");
      if (q) el.dataset.ask = q;
    } catch (_e) { /* 忽略 */ }
    return el.dataset.ask || "";
  }
  function goAgent(el) {
    var q = collectAsk(el);
    try { if (q) sessionStorage.setItem("yzAgentAsk", q); } catch (_e) { /* 忽略 */ }
    location.href = "agent.html";
  }
  /* 冒泡阶段监听：让页面自己的处理器（名山卡开抽屉等）先跑完并有机会 preventDefault，
     若已被处理（defaultPrevented）就不再抢着跳转 —— 这是三处监听器打架的根治办法。 */
  document.addEventListener("click", function (e) {
    var a = e.target && e.target.closest ? e.target.closest("a[data-ask]") : null;
    if (!a) return;
    if (e.defaultPrevented) return; /* 页面已自行处理 */
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return; /* 保留新标签/中键打开 */
    e.preventDefault();
    goAgent(a);
  });
  document.addEventListener("keydown", function (e) {
    if (e.key !== "Enter" && e.key !== " ") return;
    var a = e.target && e.target.closest ? e.target.closest("a[data-ask]") : null;
    if (!a) return;
    if (e.defaultPrevented) return;
    e.preventDefault();
    goAgent(a);
  });
  /* 兼容旧式 agent.html?ask=xxx 链接：把问题搬进 data-ask，href 收敛成干净的 agent.html。
     这样 URL 不再带问号长串，SEO 也不会把问句当页面地址。 */
  function initAskLinks() {
    document.querySelectorAll('a[href*="agent.html?ask="]').forEach(function (a) {
      collectAsk(a);
      a.setAttribute("href", "agent.html");
      if (!a.hasAttribute("tabindex")) a.setAttribute("tabindex", "0");
    });
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", initAskLinks);
  else initAskLinks();
  window.addEventListener("load", initAskLinks);

  /* ---------- 抽屉焦点管理（全站共用） ----------
     之前三个抽屉打开后 activeElement 仍是 BODY：Tab 会跑到背景内容里，
     读屏用户直接迷路。这里补齐三件事：
       1) 打开时把焦点移进面板
       2) Tab / Shift+Tab 在面板内循环（焦点陷阱）
       3) 关闭时把焦点还给触发它的元素
     用法：YzLayout.drawerFocus(抽屉容器, { open: fn, close: fn }) */
  var FOCUSABLE = 'a[href],button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])';
  function visibleFocusables(root) {
    return Array.prototype.filter.call(root.querySelectorAll(FOCUSABLE), function (el) {
      if (el.offsetParent === null && el !== document.activeElement) return false;
      return !el.closest("[hidden]");
    });
  }
  function drawerFocus(drawer, opts) {
    opts = opts || {};
    var panel = drawer.querySelector(".rd-panel") || drawer;
    var lastFocused = null;

    function onKeydown(e) {
      if (e.key === "Escape") {
        if (opts.close) opts.close();
        return;
      }
      if (e.key !== "Tab") return;
      var items = visibleFocusables(panel);
      if (!items.length) { e.preventDefault(); panel.focus(); return; }
      var first = items[0], last = items[items.length - 1];
      var cur = document.activeElement;
      if (e.shiftKey) {
        if (cur === first || !panel.contains(cur)) { e.preventDefault(); last.focus(); }
      } else {
        if (cur === last || !panel.contains(cur)) { e.preventDefault(); first.focus(); }
      }
    }
    function onFocusIn(e) {
      if (!drawer.classList.contains("on")) return;
      if (panel.contains(e.target)) return;
      /* 焦点逃出面板（鼠标点击遮罩等）→ 拉回面板内 */
      var items = visibleFocusables(panel);
      (items[0] || panel).focus();
    }

    return {
      open: function (trigger) {
        /* trigger：打开抽屉的元素。卡片若是 <article> 之类不可聚焦的元素，
           关闭时直接 focus 它会失败，需要临时补 tabindex 才能正确归还焦点。 */
        lastFocused = trigger || document.activeElement;
        /* trigger 若是 <article> 之类不可聚焦元素，focus() 会失败。
           补一个 tabindex="-1"：不进 Tab 顺序，但允许程序化聚焦。
           注意不能事后移除 —— 移除 tabindex 会让已聚焦元素立刻失焦，焦点掉回 BODY。 */
        if (lastFocused && lastFocused !== document.body &&
            !/^(A|BUTTON|INPUT|SELECT|TEXTAREA)$/.test(lastFocused.tagName) &&
            !lastFocused.hasAttribute("tabindex")) {
          lastFocused.setAttribute("tabindex", "-1");
        }
        drawer.classList.add("on");
        drawer.setAttribute("aria-hidden", "false");
        document.body.style.overflow = "hidden";
        var items = visibleFocusables(panel);
        (items[0] || panel).focus();
        document.addEventListener("keydown", onKeydown, true);
        document.addEventListener("focusin", onFocusIn, true);
      },
      close: function () {
        drawer.classList.remove("on");
        drawer.setAttribute("aria-hidden", "true");
        document.body.style.overflow = "";
        document.removeEventListener("keydown", onKeydown, true);
        document.removeEventListener("focusin", onFocusIn, true);
        if (lastFocused && document.contains(lastFocused)) {
          try { lastFocused.focus({ preventScroll: true }); } catch (_e) { /* 忽略 */ }
        }
        lastFocused = null;
      }
    };
  }
  window.YzLayout = window.YzLayout || {};
  window.YzLayout.drawerFocus = drawerFocus;
})();
