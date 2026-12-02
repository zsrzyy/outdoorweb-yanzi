/* 燕子户外 · 手机号/邮箱验证码登录（全站共用）
   用法：YZAuth.requireLogin(function(){ ... 登录后要做的动作 ... })
        YZAuth.user —— 当前用户 {id, phone(脱敏账号)} 或 null            */
(function () {
  "use strict";
  var API = (location.protocol === "file:") ? "http://localhost:3000" : "";
  var TKEY = "yanzi-token";
  var user = null;
  var readyResolve;
  var ready = new Promise(function (r) { readyResolve = r; });

  function getToken() { try { return localStorage.getItem(TKEY) || ""; } catch (e) { return ""; } }
  function setToken(t) { try { t ? localStorage.setItem(TKEY, t) : localStorage.removeItem(TKEY); } catch (e) {} }
  function api(path, opts) {
    opts = opts || {};
    opts.headers = Object.assign({ "Content-Type": "application/json" }, opts.headers || {});
    var t = getToken();
    if (t) opts.headers.Authorization = "Bearer " + t;
    return fetch(API + path, opts).then(function (r) { return r.json(); });
  }

  /* ---------- 导航栏登录入口 ---------- */
  var AVA_COLORS = [
    ["#E8703A", "#FFF7EE"], ["#9FC3AB", "#22301F"], ["#D6B98C", "#2E2A1C"],
    ["#E3A983", "#33241A"], ["#CBC9B6", "#282C20"], ["#ADBFA9", "#1F2C22"]
  ];
  var AKEY = "yanzi-ava-idx";
  function avaIdx() {
    /* 服务端存的颜色优先（换设备也一致），没设置过的老用户回退本地记录 */
    if (user && typeof user.ava_color === "number" && user.ava_color >= 0) return user.ava_color % AVA_COLORS.length;
    try { return parseInt(localStorage.getItem(AKEY), 10) || 0; } catch (e) { return 0; }
  }
  function avaColor() {
    return AVA_COLORS[avaIdx() % AVA_COLORS.length];
  }
  /* 头像：字母色块（「燕」+ 点一下换颜色） */
  function avaHtml() {
    return "燕";
  }
  function renderNav() {
    var host = document.querySelector(".nav-links");
    if (!host) return;
    var old = host.querySelector(".nav-auth");
    if (old) old.remove();
    var a = document.createElement("a");
    a.className = "nav-auth" + (user ? " signed" : "");
    if (user) {
      var c = avaColor();
      a.style.setProperty("--ava-bg", c[0]);
      a.style.setProperty("--ava-ink", c[1]);
      a.innerHTML = '<span class="na-ava">' + avaHtml() + '</span><span class="na-phone">' + displayName() + "</span>" + (unreadN ? '<b class="na-dot"></b>' : "");
      a.href = "javascript:void(0)";
      a.addEventListener("click", function (e) {
        e.preventDefault();
        openProfile();
      });
    } else {
      a.innerHTML = '<span class="na-ava">燕</span>';
      a.title = "登录";
      a.href = "javascript:void(0)";
      a.addEventListener("click", function (e) { e.preventDefault(); open(); });
    }
    /* 顺序：…导航链接 → AI 行程助手（CTA）→ 头像/昵称（最右） */
    var cta = host.querySelector(".nav-cta");
    if (!cta) host.appendChild(a);
    else if (cta.nextElementSibling) host.insertBefore(a, cta.nextElementSibling);
    else host.appendChild(a);
  }

  /* ---------- 登录弹窗（手机号 / 邮箱两种方式） ---------- */
  /* 默认登录方式 = 邮箱（免费免资质）。手机号短信通道开通后：
     把 mode 改回 "phone"，并把下方 am-tabs 里两个按钮的顺序与 on 类对调、
     amAccount 输入框的默认属性换回 tel/11/手机号 即可。 */
  var modal, accInput, codeInput, sendBtn, loginBtn, msgEl;
  var mode = "email";
  var countdown = 0, timer = null;
  var pendingAction = null;

  function injectAuthCss() {
    if (document.getElementById("yz-auth-tab-css")) return;
    var st = document.createElement("style");
    st.id = "yz-auth-tab-css";
    st.textContent =
      ".am-tabs{display:flex;gap:18px;margin:2px 0 10px}" +
      ".am-tab{background:none;border:0;padding:2px 2px 6px;cursor:pointer;font-size:14px;color:var(--ink-faint,#9AA79E);border-bottom:2px solid transparent;letter-spacing:.02em}" +
      ".am-tab.on{color:var(--ink,#ECE7DC);border-bottom-color:#E8703A}" +
      ".am-tab:hover{color:var(--ink,#ECE7DC)}";
    document.head.appendChild(st);
  }

  function ensureModal() {
    if (modal) return;
    injectAuthCss();
    modal = document.createElement("div");
    modal.className = "auth-modal";
    modal.innerHTML =
      '<div class="am-mask" data-close></div>' +
      '<div class="am-panel" role="dialog" aria-modal="true" aria-label="登录">' +
      '  <button class="am-close" data-close aria-label="关闭">✕</button>' +
      '  <svg class="am-logo" viewBox="0 0 32 32" fill="none" aria-hidden="true"><path d="M2 12 C9 14,14 13,19 7 C17 13,19 17,25 18 C19 19,15 21,12 27 C13 21,10 16,2 12 Z" fill="#E8703A"/></svg>' +
      '  <h3>登录燕子户外</h3>' +
      '  <p class="am-sub">验证码登录，新账号自动注册</p>' +
      '  <div class="am-tabs" role="tablist">' +
      '    <button type="button" class="am-tab on" data-mode="email">邮箱</button>' +
      '    <button type="button" class="am-tab" data-mode="phone">手机号</button>' +
      '  </div>' +
      '  <div class="am-field"><input id="amAccount" type="email" maxlength="80" placeholder="邮箱地址" autocomplete="email"></div>' +
      '  <div class="am-field am-code"><input id="amCode" type="text" inputmode="numeric" maxlength="6" placeholder="验证码"><button type="button" id="amSend">获取验证码</button></div>' +
      '  <button type="button" class="btn btn-primary" id="amLogin">登录</button>' +
      '  <p class="am-msg" id="amMsg"></p>' +
      '  <p class="am-tip">登录后才能发拼队帖、报名和留言</p>' +
      "</div>";
    document.body.appendChild(modal);
    accInput = modal.querySelector("#amAccount");
    codeInput = modal.querySelector("#amCode");
    sendBtn = modal.querySelector("#amSend");
    loginBtn = modal.querySelector("#amLogin");
    msgEl = modal.querySelector("#amMsg");

    modal.querySelectorAll("[data-close]").forEach(function (el) {
      el.addEventListener("click", close);
    });
    modal.querySelectorAll(".am-tab").forEach(function (t) {
      t.addEventListener("click", function () { setMode(t.getAttribute("data-mode")); });
    });
    sendBtn.addEventListener("click", sendCode);
    loginBtn.addEventListener("click", doLogin);
    codeInput.addEventListener("keydown", function (e) { if (e.key === "Enter") doLogin(); });
    document.addEventListener("keydown", function (e) {
      if (e.key === "Escape" && modal.classList.contains("on")) close();
    });
  }

  /* 手机号 / 邮箱切换：输入框类型、占位符、长度限制联动 */
  function setMode(m) {
    if (mode === m) return;
    mode = m;
    modal.querySelectorAll(".am-tab").forEach(function (t) {
      t.classList.toggle("on", t.getAttribute("data-mode") === m);
    });
    accInput.value = "";
    accInput.type = (m === "phone") ? "tel" : "email";
    accInput.maxLength = (m === "phone") ? 11 : 80;
    accInput.placeholder = (m === "phone") ? "手机号" : "邮箱地址";
    accInput.autocomplete = (m === "phone") ? "tel" : "email";
    say("");
    resetSend();
    accInput.focus();
  }

  /* 校验当前输入：合法返回规范化后的账号（邮箱统一小写），不合法返回 null */
  function validAccount() {
    var v = accInput.value.trim();
    if (mode === "phone") return /^1\d{10}$/.test(v) ? v : null;
    return (/^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/.test(v) && v.length <= 80) ? v.toLowerCase() : null;
  }

  function badAccountText() {
    return (mode === "phone") ? "请输入 11 位手机号" : "请输入正确的邮箱地址";
  }

  function say(text, bad) {
    msgEl.textContent = text;
    msgEl.className = "am-msg" + (bad ? " bad" : "");
  }

  function open(cb) {
    ensureModal();
    pendingAction = cb || null;
    msgEl.textContent = "";
    accInput.value = "";
    codeInput.value = "";
    modal.classList.add("on");
    document.body.style.overflow = "hidden";
    setTimeout(function () { accInput.focus(); }, 300);
  }

  function close() {
    modal.classList.remove("on");
    document.body.style.overflow = "";
    pendingAction = null;
  }

  function sendCode() {
    var v = validAccount();
    if (!v) { say(badAccountText(), true); return; }
    sendBtn.disabled = true;
    sendBtn.textContent = "发送中…";
    var body = (mode === "phone") ? { phone: v } : { email: v };
    api("/api/auth/send-code", { method: "POST", body: JSON.stringify(body) })
      .then(function (res) {
        if (res.error) { say(res.error, true); resetSend(); return; }
        say(res.message + (res.devCode ? "（开发模式验证码：" + res.devCode + "）" : ""));
        codeInput.focus();
        countdown = 60;
        sendBtn.classList.add("cool");
        tick();
      })
      .catch(function () { say("网络错误，稍后再试", true); resetSend(); });
  }

  function tick() {
    sendBtn.textContent = countdown + "s 后重发";
    if (countdown-- <= 0) { resetSend(); return; }
    timer = setTimeout(tick, 1000);
  }
  function resetSend() {
    clearTimeout(timer);
    countdown = 0;
    sendBtn.disabled = false;
    sendBtn.classList.remove("cool");
    sendBtn.textContent = "获取验证码";
  }

  function doLogin() {
    var v = validAccount();
    var code = codeInput.value.trim();
    if (!v) { say(badAccountText(), true); return; }
    if (!/^\d{4,6}$/.test(code)) { say("请输入验证码", true); return; }
    loginBtn.disabled = true;
    loginBtn.textContent = "登录中…";
    var body = (mode === "phone") ? { phone: v, code: code } : { email: v, code: code };
    api("/api/auth/login", { method: "POST", body: JSON.stringify(body) })
      .then(function (res) {
        loginBtn.disabled = false;
        loginBtn.textContent = "登录";
        if (res.error) { say(res.error, true); return; }
        setToken(res.token);
        user = { id: undefined, phone: res.phone };
        /* 拿完整用户信息 */
        api("/api/me").then(function (me) {
          if (me.id) {
            user = me;
            if (me.freshToken) setToken(me.freshToken);
          }
          renderNav();
          refreshUnread();
        });
        var fn = pendingAction; /* 先取出再关弹窗，close 会清空 pendingAction */
        close();
        toast("登录成功，欢迎回来");
        if (fn) { pendingAction = null; fn(); }
      })
      .catch(function () { loginBtn.disabled = false; loginBtn.textContent = "登录"; say("网络错误，稍后再试", true); });
  }

  function logout() {
    setToken("");
    user = null;
    renderNav();
    toast("已退出登录");
  }

  /* 未登录时调用：弹登录框，成功后继续 fn */
  function requireLogin(fn) {
    if (user) { fn(); return; }
    open(fn);
  }

  /* ---------- 我的 · 侧边栏 ---------- */
  var drawer, pfAva, pfName, pfSince, pfStats, pfOut, pfNickEdit;

  function injectPfCss() {
    if (document.getElementById("yz-pf-nick-css")) return;
    var st = document.createElement("style");
    st.id = "yz-pf-nick-css";
    st.textContent =
      ".pf-nick{display:flex;align-items:center;gap:8px;margin-top:2px}" +
      ".pf-nick-name{font-size:13px;color:var(--ink-soft,#ECE7DC);max-width:150px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}" +
      ".pf-nick-edit{font-size:11.5px;color:#E8703A;background:none;border:0;padding:2px 4px;cursor:pointer;letter-spacing:.05em}" +
      ".pf-nick-edit:hover{text-decoration:underline}" +
      ".pf-nick-form{display:flex;align-items:center;gap:6px}" +
      ".pf-nick-form input{width:120px;background:#0D1310;border:1px solid rgba(236,231,220,.18);border-radius:6px;color:var(--ink,#ECE7DC);font-size:13px;padding:4px 8px;outline:none}" +
      ".pf-nick-form input:focus{border-color:rgba(232,112,58,.6)}" +
      ".pf-nick-ok,.pf-nick-cancel{font-size:11.5px;background:none;border:0;cursor:pointer;padding:2px 4px;letter-spacing:.05em}" +
      ".pf-nick-ok{color:#E8703A}.pf-nick-cancel{color:var(--ink-faint,#9AA79E)}" +
      ".pf-nick-ok:hover,.pf-nick-cancel:hover{text-decoration:underline}";
    document.head.appendChild(st);
  }

  /* 展示名 = 昵称（没设置就用「旅人xxxx」兜底）；不再展示邮箱/手机号 */
  function displayName() {
    var n = user ? String(user.nick_name || user.nickFallback || "旅人").trim() : "旅人";
    return n || "旅人";
  }

  function renderNick() {
    if (!pfName) return;
    pfName.textContent = displayName();
    pfName.title = displayName();
  }

  function editNick() {
    if (drawer.querySelector(".pf-nick-form")) return; /* 已在编辑中 */
    pfName.style.display = "none";
    pfNickEdit.style.display = "none";
    var form = document.createElement("div");
    form.className = "pf-nick-form";
    var input = document.createElement("input");
    input.type = "text";
    input.maxLength = 16;
    input.value = user.nick_name || "";
    input.placeholder = "2-16 个字";
    var ok = document.createElement("button");
    ok.type = "button"; ok.className = "pf-nick-ok"; ok.textContent = "保存";
    var cancel = document.createElement("button");
    cancel.type = "button"; cancel.className = "pf-nick-cancel"; cancel.textContent = "取消";
    form.appendChild(input); form.appendChild(ok); form.appendChild(cancel);
    pfName.parentNode.insertBefore(form, pfName.nextSibling); /* 输入框顶替昵称的位置 */
    input.focus(); input.select();

    function endEdit() {
      form.remove();
      pfName.style.display = "";
      pfNickEdit.style.display = "";
      renderNick();
      renderNav(); /* 导航上的称呼同步 */
    }
    function save() {
      var nick = input.value.trim();
      if (!nick) { endEdit(); return; } /* 留空 = 保持默认 */
      ok.disabled = true; ok.textContent = "保存中…";
      api("/api/me", { method: "PATCH", body: JSON.stringify({ nick: nick }) })
        .then(function (r) {
          if (r.error) { ok.disabled = false; ok.textContent = "保存"; input.focus(); toast(r.error); return; }
          if (r.nick_name) user.nick_name = r.nick_name;
          toast("昵称已更新");
          endEdit();
        })
        .catch(function () { ok.disabled = false; ok.textContent = "保存"; toast("网络错误，稍后再试"); });
    }
    ok.addEventListener("click", save);
    cancel.addEventListener("click", endEdit);
    input.addEventListener("keydown", function (e) {
      if (e.key === "Enter") save();
      if (e.key === "Escape") endEdit();
    });
  }

  function ensureDrawer() {
    if (drawer) return;
    drawer = document.createElement("div");
    drawer.className = "pf-drawer";
    drawer.innerHTML =
      '<div class="pf-mask" data-close></div>' +
      '<aside class="pf-panel" role="dialog" aria-modal="true" aria-label="我的">' +
      '  <button class="pf-close" data-close aria-label="关闭">✕</button>' +
      '  <div class="pf-me">' +
      '    <button type="button" class="pf-ava" id="pfAva" title="点一下，换个颜色">燕</button>' +
      '    <div class="pf-id"><b id="pfName"></b><span id="pfSince"></span>' +
      '      <div class="pf-nick"><button type="button" class="pf-nick-edit" id="pfNickEdit">改昵称</button></div>' +
      '    </div>' +
      '  </div>' +
      '  <div class="pf-stats" id="pfStats"><span class="pf-loading">正在翻你的记录…</span></div>' +
      '  <div class="pf-links">' +
      '    <a href="javascript:void(0)" id="pfChats"><span>我的私信<b class="pf-badge" id="pfChatBadge" style="display:none"></b></span><i>→</i></a>' +
      '    <a href="wall.html?mine=1"><span>我的便签</span><i>→</i></a>' +
      '    <a href="buddies.html?mine=1"><span>我的拼队帖</span><i>→</i></a>' +
      '  </div>' +
      '  <button type="button" class="pf-out" id="pfOut">退出登录</button>' +
      '  <p class="pf-tip">点头像可以换个颜色</p>' +
      "</aside>";
    document.body.appendChild(drawer);
    injectPfCss();
    pfAva = drawer.querySelector("#pfAva");
    pfName = drawer.querySelector("#pfName");
    pfSince = drawer.querySelector("#pfSince");
    pfStats = drawer.querySelector("#pfStats");
    pfOut = drawer.querySelector("#pfOut");
    pfNickEdit = drawer.querySelector("#pfNickEdit");
    pfNickEdit.addEventListener("click", editNick);

    drawer.querySelectorAll("[data-close]").forEach(function (el) {
      el.addEventListener("click", closeProfile);
    });
    pfAva.addEventListener("click", function () {
      var next = (avaIdx() + 1) % AVA_COLORS.length;
      try { localStorage.setItem(AKEY, String(next)); } catch (e) {}
      user.ava_color = next; /* 本地先生效，服务端异步跟 */
      renderAva();
      api("/api/me", { method: "PATCH", body: JSON.stringify({ color: next }) })
        .then(function (r) { if (!r.error && typeof r.ava_color === "number") user.ava_color = r.ava_color; })
        .catch(function () {});
      toast("换了个新颜色");
    });
    pfOut.addEventListener("click", function () {
      closeProfile();
      logout();
    });
    var pfChats = drawer.querySelector("#pfChats");
    if (pfChats) pfChats.addEventListener("click", function () {
      closeProfile();
      openChatList();
    });
    document.addEventListener("keydown", function (e) {
      if (e.key === "Escape" && drawer.classList.contains("on")) closeProfile();
    });
  }

  /* 头像统一渲染：字母 + 颜色，侧栏与导航同步 */
  function renderAva() {
    var c = avaColor();
    pfAva.style.setProperty("--ava-bg", c[0]);
    pfAva.style.setProperty("--ava-ink", c[1]);
    pfAva.innerHTML = avaHtml();
    renderNav();
  }

  function fillProfile() {
    renderAva();
    refreshUnread();
    pfSince.textContent = user.created_at ? "加入于 " + String(user.created_at).slice(0, 10) : "";
    renderNick();
    pfStats.innerHTML = '<span class="pf-loading">正在翻你的记录…</span>';

    /* 优先走服务端单次统计（B4 分页后列表接口不再保证全量） */
    api("/api/me/stats").then(function (s) {
      if (s && typeof s.posts === "number" && !s.error) {
        pfStats.innerHTML =
          '<div class="pf-stat"><b>' + (s.notes || 0) + "</b><span>墙上的便签</span></div>" +
          '<div class="pf-stat"><b>' + s.posts + "</b><span>发的拼队帖</span></div>" +
          '<div class="pf-stat"><b>' + (s.joins || 0) + "</b><span>收到的报名</span></div>";
        return;
      }
      legacyStats();
    }).catch(legacyStats);

    /* 旧服务端兜底：拉全量列表自己数 */
    function legacyStats() {
      var notes = null, posts = null, joins = null;
      function done() {
        if (notes === null || posts === null) return;
        pfStats.innerHTML =
          '<div class="pf-stat"><b>' + notes + "</b><span>墙上的便签</span></div>" +
          '<div class="pf-stat"><b>' + posts + "</b><span>发的拼队帖</span></div>" +
          '<div class="pf-stat"><b>' + (joins || 0) + "</b><span>收到的报名</span></div>";
      }
      api("/api/messages").then(function (rows) {
        notes = Array.isArray(rows) ? rows.filter(function (m) { return m.mine; }).length : 0;
        done();
      }).catch(function () { notes = 0; done(); });
      api("/api/posts").then(function (rows) {
        var mine = Array.isArray(rows) ? rows.filter(function (m) { return m.mine; }) : [];
        posts = mine.length;
        joins = mine.reduce(function (s, m) { return s + (m.joined || 0); }, 0);
        done();
      }).catch(function () { posts = 0; done(); });
    }
  }

  function openProfile() {
    if (!user) { open(); return; }
    ensureDrawer();
    fillProfile();
    drawer.classList.add("on");
    document.body.style.overflow = "hidden";
  }

  function closeProfile() {
    if (!drawer) return;
    drawer.classList.remove("on");
    document.body.style.overflow = "";
  }

  /* ---------- 私信（会话列表 + 对话；4s 轮询收新消息） ---------- */
  var chatDrawer = null, cdList = null, cdThread = null, cdMsgs = null, cdInput = null, cdSend = null;
  var cdTitle = null, cdSub = null, cdBack = null, cdPeerAva = null;
  var chatOpenId = null, chatLastMsgId = 0, chatPoll = null, unreadN = 0;
  var chatLastFrom = "", chatLastAt = "", chatPeerName = "";

  /* 对方头像：按名字取稳定配色（复用站点色板），取名字首字 */
  function nameHash(s) {
    var h = 0; s = String(s || "");
    for (var i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0;
    return h;
  }
  function peerColor(name) { return AVA_COLORS[nameHash(name) % AVA_COLORS.length]; }
  function peerInitial(name) {
    var s = String(name || "旅").trim();
    return s ? s.charAt(0).toUpperCase() : "旅";
  }

  function injectChatCss() {
    if (document.getElementById("yz-chat-css")) return;
    var st = document.createElement("style");
    st.id = "yz-chat-css";
    st.textContent =
      /* 面板 */
      ".chat-drawer{position:fixed;inset:0;z-index:1300;display:none}" +
      ".chat-drawer.on{display:block}" +
      ".cd-mask{position:absolute;inset:0;background:rgba(6,10,8,.6)}" +
      ".cd-panel{position:absolute;top:0;right:0;height:100%;width:min(440px,100%);background:#0C120F;border-left:1px solid rgba(236,231,220,.08);box-shadow:-24px 0 60px rgba(0,0,0,.45);display:flex;flex-direction:column;transform:translateX(102%);transition:transform .34s cubic-bezier(.22,.8,.3,1)}" +
      ".chat-drawer.on .cd-panel{transform:none}" +
      /* 头部 */
      ".cd-head{display:flex;align-items:center;gap:6px;min-height:62px;padding:10px 10px 10px 8px;border-bottom:1px solid rgba(236,231,220,.07)}" +
      ".cd-back,.cd-close{width:34px;height:34px;flex:none;display:flex;align-items:center;justify-content:center;border:0;background:none;border-radius:50%;color:rgba(236,231,220,.55);cursor:pointer;transition:background .18s,color .18s,transform .15s}" +
      ".cd-back:hover,.cd-close:hover{background:rgba(236,231,220,.07);color:#ECE7DC}" +
      ".cd-back:active,.cd-close:active{transform:scale(.94)}" +
      ".cd-peer{flex:1;min-width:0;display:flex;align-items:center;gap:10px;padding-left:2px}" +
      ".cd-peer-ava{width:32px;height:32px;border-radius:50%;flex:none;display:flex;align-items:center;justify-content:center;font-size:13px;font-weight:500;text-transform:uppercase}" +
      ".cd-peer-t{min-width:0;display:flex;flex-direction:column;gap:1px}" +
      ".cd-peer-t b{font-size:14.5px;font-weight:500;color:#ECE7DC;letter-spacing:.02em;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}" +
      ".cd-sub{font-size:11px;color:rgba(236,231,220,.38);letter-spacing:.05em}" +
      /* 会话列表 */
      ".cd-list{flex:1;overflow:auto;padding:6px 0}" +
      ".cd-item{display:flex;align-items:center;gap:12px;padding:12px 18px;cursor:pointer;transition:background .16s}" +
      ".cd-item:hover{background:rgba(236,231,220,.045)}" +
      ".cd-item:active{background:rgba(236,231,220,.075)}" +
      ".cd-item-ava{width:44px;height:44px;border-radius:50%;flex:none;display:flex;align-items:center;justify-content:center;font-size:16px;font-weight:500;text-transform:uppercase}" +
      ".cd-item-main{flex:1;min-width:0}" +
      ".cd-item-top{display:flex;align-items:baseline;justify-content:space-between;gap:10px}" +
      ".cd-item-top b{font-size:14px;font-weight:500;color:#ECE7DC;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}" +
      ".cd-item-top time{font-size:11px;color:rgba(236,231,220,.33);flex:none;letter-spacing:.02em}" +
      ".cd-item-last{font-size:12.5px;color:rgba(236,231,220,.44);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;margin-top:3px}" +
      ".cd-item.has-unread .cd-item-last{color:rgba(236,231,220,.72)}" +
      ".cd-badge{min-width:18px;height:18px;padding:0 5px;border-radius:9px;background:#E8703A;color:#FFF7EE;font-size:11px;font-weight:500;display:inline-flex;align-items:center;justify-content:center;flex:none}" +
      /* 对话 */
      ".cd-thread{flex:1;display:flex;flex-direction:column;min-height:0}" +
      ".cd-msgs{flex:1;overflow:auto;padding:16px 16px 10px;display:flex;flex-direction:column}" +
      ".cd-day{align-self:center;margin:6px 0 4px;padding:3px 10px;border-radius:999px;background:rgba(236,231,220,.06);color:rgba(236,231,220,.42);font-size:11px;letter-spacing:.06em}" +
      ".cd-mrow{display:flex;align-items:flex-start;gap:8px;margin-top:14px;animation:cdIn .22s cubic-bezier(.22,.8,.3,1)}" +
      ".cd-mrow.same{margin-top:4px}" +
      ".cd-mrow.me{justify-content:flex-end}" +
      ".cd-mava{width:26px;height:26px;border-radius:50%;flex:none;display:flex;align-items:center;justify-content:center;font-size:11px;font-weight:500;text-transform:uppercase;margin-top:1px}" +
      ".cd-mava.ghost{visibility:hidden}" +
      ".cd-mstack{display:flex;flex-direction:column;max-width:76%;min-width:0}" +
      ".cd-mrow.me .cd-mstack{align-items:flex-end}" +
      ".cd-bubble{padding:9px 13px;border-radius:16px;font-size:14px;line-height:1.6;word-break:break-word;white-space:pre-wrap;letter-spacing:.01em}" +
      ".cd-mrow.peer .cd-bubble{background:#1A221D;color:#E9E3D8;border:1px solid rgba(236,231,220,.06);border-bottom-left-radius:6px}" +
      ".cd-mrow.me .cd-bubble{background:#E8703A;color:#FFF9F2;border-bottom-right-radius:6px}" +
      ".cd-mtime{margin-top:4px;font-size:10.5px;color:rgba(236,231,220,.3);letter-spacing:.04em}" +
      /* 输入区 */
      ".cd-compose{padding:10px 14px calc(12px + env(safe-area-inset-bottom));border-top:1px solid rgba(236,231,220,.07)}" +
      ".cd-box{display:flex;align-items:flex-end;gap:8px;background:#141B16;border:1px solid rgba(236,231,220,.1);border-radius:22px;padding:5px 5px 5px 16px;transition:border-color .2s}" +
      ".cd-box:focus-within{border-color:rgba(232,112,58,.5)}" +
      ".cd-box textarea{flex:1;resize:none;border:0;background:none;color:#ECE7DC;font:14px/1.55 inherit;padding:5px 0;outline:none;max-height:108px}" +
      ".cd-box textarea::placeholder{color:rgba(236,231,220,.3)}" +
      ".cd-send{width:34px;height:34px;border-radius:50%;border:0;background:#E8703A;color:#FFF9F2;display:flex;align-items:center;justify-content:center;cursor:pointer;flex:none;transition:transform .15s,background .2s}" +
      ".cd-send:hover:not(:disabled){background:#F07C46}" +
      ".cd-send:active:not(:disabled){transform:scale(.92)}" +
      ".cd-send:disabled{background:rgba(236,231,220,.08);color:rgba(236,231,220,.28);cursor:default}" +
      /* 空状态 */
      ".cd-empty-wrap{flex:1;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:12px;padding:40px 32px;text-align:center}" +
      ".cd-empty-icon{width:52px;height:52px;border-radius:50%;display:flex;align-items:center;justify-content:center;background:rgba(236,231,220,.05);color:rgba(236,231,220,.35);margin-bottom:2px}" +
      ".cd-empty-title{font-size:14.5px;color:rgba(236,231,220,.72);font-weight:500}" +
      ".cd-empty-tip{font-size:12.5px;line-height:1.8;color:rgba(236,231,220,.4);max-width:240px}" +
      ".cd-empty-cta{margin-top:4px;display:inline-flex;align-items:center;gap:6px;padding:8px 18px;border:1px solid rgba(232,112,58,.45);border-radius:999px;color:#F0A077;font-size:12.5px;text-decoration:none;letter-spacing:.03em;transition:background .2s}" +
      ".cd-empty-cta:hover{background:rgba(232,112,58,.12)}" +
      ".cd-thread-empty{flex:1;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:8px;padding:40px 32px;text-align:center}" +
      ".cd-thread-empty .cd-big-ava{width:56px;height:56px;border-radius:50%;display:flex;align-items:center;justify-content:center;font-size:20px;font-weight:500;text-transform:uppercase;margin-bottom:6px}" +
      ".cd-thread-empty b{font-size:14.5px;color:rgba(236,231,220,.78);font-weight:500}" +
      ".cd-thread-empty span{font-size:12.5px;line-height:1.8;color:rgba(236,231,220,.4)}" +
      "@keyframes cdIn{from{opacity:0;transform:translateY(6px)}to{opacity:1;transform:none}}" +
      "@media (prefers-reduced-motion: reduce){.cd-mrow{animation:none}.cd-panel{transition:none}.cd-send{transition:none}}" +
      ".cd-list,.cd-msgs{scrollbar-width:thin;scrollbar-color:rgba(236,231,220,.22) transparent}" +
      ".cd-list::-webkit-scrollbar,.cd-msgs::-webkit-scrollbar{width:4px}" +
      ".cd-list::-webkit-scrollbar-thumb,.cd-msgs::-webkit-scrollbar-thumb{background:rgba(236,231,220,.16);border-radius:4px}" +
      ".cd-list::-webkit-scrollbar-thumb:hover,.cd-msgs::-webkit-scrollbar-thumb:hover{background:rgba(236,231,220,.3)}" +
      ".cd-list::-webkit-scrollbar-track,.cd-msgs::-webkit-scrollbar-track{background:transparent}" +
      ".pf-badge{display:inline-flex;align-items:center;justify-content:center;min-width:16px;height:16px;border-radius:8px;background:#E8703A;color:#FFF7EE;font-size:10.5px;padding:0 4px;margin-left:6px;font-weight:400}" +
      ".nav-auth{position:relative}" +
      ".na-dot{position:absolute;top:2px;right:4px;width:8px;height:8px;border-radius:50%;background:#E8703A;border:1.5px solid #101713}";
    document.head.appendChild(st);
  }

  function ensureChat() {
    if (chatDrawer) return;
    injectChatCss();
    var ICON_BACK = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M15 5l-7 7 7 7" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>';
    var ICON_X = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>';
    var ICON_SEND = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M12 19V5m0 0l-6 6m6-6l6 6" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>';
    chatDrawer = document.createElement("div");
    chatDrawer.className = "chat-drawer";
    chatDrawer.innerHTML =
      '<div class="cd-mask" data-cd="close"></div>' +
      '<aside class="cd-panel" role="dialog" aria-modal="true" aria-label="私信">' +
      '  <header class="cd-head">' +
      '    <button type="button" class="cd-back" id="cdBack" aria-label="返回会话列表" style="display:none">' + ICON_BACK + "</button>" +
      '    <div class="cd-peer">' +
      '      <span class="cd-peer-ava" id="cdPeerAva" style="display:none"></span>' +
      '      <div class="cd-peer-t"><b id="cdTitle">私信</b><span class="cd-sub" id="cdSub"></span></div>' +
      "    </div>" +
      '    <button type="button" class="cd-close" data-cd="close" aria-label="关闭">' + ICON_X + "</button>" +
      "  </header>" +
      '  <div class="cd-list" id="cdList"></div>' +
      '  <div class="cd-thread" id="cdThread" style="display:none">' +
      '    <div class="cd-msgs" id="cdMsgs"></div>' +
      '    <div class="cd-compose">' +
      '      <div class="cd-box">' +
      '        <textarea id="cdInput" rows="1" maxlength="500" placeholder="说点什么…"></textarea>' +
      '        <button type="button" class="cd-send" id="cdSend" aria-label="发送" disabled>' + ICON_SEND + "</button>" +
      "      </div>" +
      "    </div>" +
      "  </div>" +
      "</aside>";
    document.body.appendChild(chatDrawer);
    cdList = chatDrawer.querySelector("#cdList");
    cdThread = chatDrawer.querySelector("#cdThread");
    cdMsgs = chatDrawer.querySelector("#cdMsgs");
    cdInput = chatDrawer.querySelector("#cdInput");
    cdSend = chatDrawer.querySelector("#cdSend");
    cdTitle = chatDrawer.querySelector("#cdTitle");
    cdSub = chatDrawer.querySelector("#cdSub");
    cdBack = chatDrawer.querySelector("#cdBack");
    cdPeerAva = chatDrawer.querySelector("#cdPeerAva");

    chatDrawer.querySelectorAll('[data-cd="close"]').forEach(function (el) {
      el.addEventListener("click", closeChat);
    });
    cdBack.addEventListener("click", showChatList);
    cdSend.addEventListener("click", sendChat);
    cdInput.addEventListener("keydown", function (e) {
      if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); sendChat(); }
    });
    cdInput.addEventListener("input", function () {
      cdSend.disabled = !String(cdInput.value || "").trim();
      cdInput.style.height = "auto";
      cdInput.style.height = Math.min(cdInput.scrollHeight, 108) + "px";
    });
    document.addEventListener("keydown", function (e) {
      if (e.key === "Escape" && chatDrawer.classList.contains("on")) closeChat();
    });
  }

  function fmtChatTime(v) {
    if (!v) return "";
    var s = String(v).replace("T", " ");
    var m = s.match(/^(\d{4})-(\d{2})-(\d{2})\s*(\d{2}):(\d{2})/);
    if (!m) return s.slice(0, 10);
    var now = new Date();
    if (+m[1] === now.getFullYear() && +m[2] === now.getMonth() + 1 && +m[3] === now.getDate()) return m[4] + ":" + m[5];
    return m[2] + "-" + m[3];
  }

  function parseAt(v) {
    var m = String(v || "").match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})/);
    return m ? new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]) : null;
  }
  function gapMin(a, b) {
    var A = parseAt(a), B = parseAt(b);
    if (!A || !B) return 9999;
    return Math.abs(B - A) / 60000;
  }
  function clockOf(v) {
    var d = parseAt(v);
    if (!d) return "";
    return ("0" + d.getHours()).slice(-2) + ":" + ("0" + d.getMinutes()).slice(-2);
  }
  function dayLabel(v) {
    var d = parseAt(v);
    if (!d) return "";
    var now = new Date();
    if (d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth() && d.getDate() === now.getDate()) return "今天";
    var y = new Date(now.getTime() - 864e5);
    if (d.getFullYear() === y.getFullYear() && d.getMonth() === y.getMonth() && d.getDate() === y.getDate()) return "昨天";
    return d.getFullYear() + "-" + ("0" + (d.getMonth() + 1)).slice(-2) + "-" + ("0" + d.getDate()).slice(-2);
  }

  function closeChat() {
    if (!chatDrawer || !chatDrawer.classList.contains("on")) return;
    chatDrawer.classList.remove("on");
    document.body.style.overflow = "";
    stopChatPoll();
    chatOpenId = null;
    refreshUnread();
  }

  function stopChatPoll() {
    if (chatPoll) { clearInterval(chatPoll); chatPoll = null; }
  }

  function showChatList() {
    ensureChat();
    cdTitle.textContent = "私信";
    cdSub.textContent = "";
    cdPeerAva.style.display = "none";
    cdBack.style.display = "none";
    cdThread.style.display = "none";
    cdList.style.display = "";
    chatOpenId = null;
    stopChatPoll();
    cdList.innerHTML = '<div class="cd-empty-wrap"><span class="cd-empty-tip">正在加载…</span></div>';
    api("/api/chats").then(function (r) {
      if (r.error) {
        cdList.innerHTML = '<div class="cd-empty-wrap"><span class="cd-empty-tip">' + r.error + "</span></div>";
        return;
      }
      var rows = r.rows || [];
      if (!rows.length) {
        var icon = '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M21 12a8 8 0 0 1-8 8H5l-2 2V12a8 8 0 0 1 8-8h2a8 8 0 0 1 8 8z" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"/></svg>';
        cdList.innerHTML =
          '<div class="cd-empty-wrap">' +
          '  <div class="cd-empty-icon">' + icon + "</div>" +
          '  <p class="cd-empty-title">还没有私信</p>' +
          '  <p class="cd-empty-tip">去「找搭子」看中谁的帖子，点「私信 TA」就能聊起来</p>' +
          '  <a class="cd-empty-cta" href="buddies.html">去找搭子</a>' +
          "</div>";
        return;
      }
      var totalUnread = 0;
      cdList.innerHTML = "";
      rows.forEach(function (c) {
        totalUnread += c.unread || 0;
        var col = peerColor(c.peerName);
        var item = document.createElement("div");
        item.className = "cd-item" + (c.unread > 0 ? " has-unread" : "");
        var ava = document.createElement("div");
        ava.className = "cd-item-ava";
        ava.style.background = col[0];
        ava.style.color = col[1];
        ava.textContent = peerInitial(c.peerName);
        var main = document.createElement("div");
        main.className = "cd-item-main";
        var top = document.createElement("div");
        top.className = "cd-item-top";
        var nm = document.createElement("b");
        nm.textContent = c.peerName;
        var tm = document.createElement("time");
        tm.textContent = fmtChatTime(c.lastAt);
        top.appendChild(nm); top.appendChild(tm);
        var last = document.createElement("div");
        last.className = "cd-item-last";
        last.textContent = c.last || "还没有消息";
        main.appendChild(top); main.appendChild(last);
        item.appendChild(ava); item.appendChild(main);
        if (c.unread > 0) {
          var bd = document.createElement("b");
          bd.className = "cd-badge";
          bd.textContent = c.unread > 99 ? "99+" : String(c.unread);
          item.appendChild(bd);
        }
        item.addEventListener("click", function () { openThread(c.id, c.peerName); });
        cdList.appendChild(item);
      });
      cdSub.textContent = totalUnread ? totalUnread + " 条未读" : "";
    }).catch(function () {
      cdList.innerHTML = '<div class="cd-empty-wrap"><span class="cd-empty-tip">网络错误，稍后再试</span></div>';
    });
  }

  function openChatList() {
    if (!user) { open(); return; }
    ensureChat();
    chatDrawer.classList.add("on");
    document.body.style.overflow = "hidden";
    showChatList();
    refreshUnread();
  }

  /* 与某人开聊（找搭子的「私信 TA」入口） */
  function openChat(peerId, peerName) {
    if (!user) { open(function () { openChat(peerId, peerName); }); return; }
    ensureChat();
    api("/api/chats/with", { method: "POST", body: JSON.stringify({ userId: peerId }) })
      .then(function (r) {
        if (r.error) { toast(r.error); return; }
        chatDrawer.classList.add("on");
        document.body.style.overflow = "hidden";
        openThread(r.id, r.peerName || peerName || "对方");
      })
      .catch(function () { toast("网络错误，稍后再试"); });
  }

  function openThread(id, name) {
    ensureChat();
    chatOpenId = id;
    chatLastMsgId = 0;
    chatLastFrom = "";
    chatLastAt = "";
    chatPeerName = name || "对方";
    var col = peerColor(chatPeerName);
    cdPeerAva.style.display = "";
    cdPeerAva.style.background = col[0];
    cdPeerAva.style.color = col[1];
    cdPeerAva.textContent = peerInitial(chatPeerName);
    cdTitle.textContent = chatPeerName;
    cdSub.textContent = "仅你俩可见";
    cdBack.style.display = "";
    cdList.style.display = "none";
    cdThread.style.display = "";
    cdMsgs.innerHTML = "";
    if (!chatDrawer.classList.contains("on")) {
      chatDrawer.classList.add("on");
      document.body.style.overflow = "hidden";
    }
    loadMsgs(true);
    stopChatPoll();
    chatPoll = setInterval(function () { loadMsgs(false); }, 4000);
  }

  function renderDay(at) {
    var d = document.createElement("div");
    d.className = "cd-day";
    d.textContent = dayLabel(at);
    cdMsgs.appendChild(d);
  }

  function renderEmptyThread() {
    var col = peerColor(chatPeerName);
    cdMsgs.innerHTML =
      '<div class="cd-thread-empty">' +
      '  <span class="cd-big-ava"></span>' +
      "  <b></b>" +
      "  <span>发条消息，约个山</span>" +
      "</div>";
    var ava = cdMsgs.querySelector(".cd-big-ava");
    ava.style.background = col[0];
    ava.style.color = col[1];
    ava.textContent = peerInitial(chatPeerName);
    cdMsgs.querySelector("b").textContent = "和 " + chatPeerName + " 打个招呼吧";
  }

  function loadMsgs(reset) {
    if (!chatOpenId) return;
    var url = "/api/chats/" + chatOpenId + "/messages" + (reset ? "" : "?after=" + chatLastMsgId);
    api(url).then(function (r) {
      if (r.error) {
        if (reset) cdMsgs.innerHTML = '<div class="cd-empty-wrap"><span class="cd-empty-tip">' + r.error + "</span></div>";
        return;
      }
      var rows = r.rows || [];
      var added = false;
      if (reset) {
        cdMsgs.innerHTML = "";
        chatLastFrom = "";
        chatLastAt = "";
        if (rows.length) renderDay(rows[0].at);
        else renderEmptyThread();
      }
      rows.forEach(function (m) {
        if (m.id <= chatLastMsgId) return;
        if (!added) {
          var ph = cdMsgs.querySelector(".cd-thread-empty, .cd-empty-wrap");
          if (ph) ph.remove();
        }
        added = true;
        var mine = (m.from === user.id);
        var side = mine ? "me" : "peer";
        var same = chatLastFrom === side && gapMin(chatLastAt, m.at) < 5;
        var row = document.createElement("div");
        row.className = "cd-mrow " + side + (same ? " same" : "");
        if (!mine) {
          var va = document.createElement("span");
          va.className = "cd-mava" + (same ? " ghost" : "");
          var col = peerColor(chatPeerName);
          va.style.background = col[0];
          va.style.color = col[1];
          va.textContent = peerInitial(chatPeerName);
          row.appendChild(va);
        }
        var stack = document.createElement("div");
        stack.className = "cd-mstack";
        var bub = document.createElement("div");
        bub.className = "cd-bubble";
        bub.textContent = m.text;
        stack.appendChild(bub);
        if (!same) {
          var t = document.createElement("span");
          t.className = "cd-mtime";
          t.textContent = clockOf(m.at);
          stack.appendChild(t);
        }
        row.appendChild(stack);
        cdMsgs.appendChild(row);
        chatLastMsgId = Math.max(chatLastMsgId, m.id);
        chatLastFrom = side;
        chatLastAt = m.at;
      });
      if (added) {
        cdMsgs.scrollTop = cdMsgs.scrollHeight;
        refreshUnread();
      }
    }).catch(function () {});
  }

  function sendChat() {
    var text = String(cdInput.value || "").trim();
    if (!chatOpenId) return;
    if (!text) { cdInput.focus(); return; }
    cdSend.disabled = true;
    cdInput.value = "";
    cdInput.style.height = "";
    api("/api/chats/" + chatOpenId + "/messages", { method: "POST", body: JSON.stringify({ text: text }) })
      .then(function (r) {
        if (r.error) {
          toast(r.error);
          cdInput.value = text;
          cdSend.disabled = false;
          return;
        }
        loadMsgs(false);
        cdInput.focus();
      })
      .catch(function () {
        cdSend.disabled = false;
        toast("网络错误，稍后再试");
        cdInput.value = text;
      });
  }

  /* 未读角标：导航头像小红点 + 个人中心「我的私信」数字 */
  function refreshUnread() {
    if (!user) { unreadN = 0; renderNav(); return; }
    api("/api/chats/unread").then(function (r) {
      unreadN = (r && typeof r.n === "number") ? r.n : 0;
      renderNav();
      var b = document.getElementById("pfChatBadge");
      if (b) {
        b.textContent = unreadN > 99 ? "99+" : String(unreadN);
        b.style.display = unreadN ? "" : "none";
      }
    }).catch(function () {});
  }

  /* ---------- 轻提示 ---------- */
  var toastEl = null;
  function toast(text) {
    if (!toastEl) {
      toastEl = document.createElement("div");
      toastEl.className = "auth-toast";
      document.body.appendChild(toastEl);
    }
    toastEl.textContent = text;
    toastEl.classList.add("show");
    clearTimeout(toastEl._t);
    toastEl._t = setTimeout(function () { toastEl.classList.remove("show"); }, 2400);
  }

  /* ---------- 启动 ---------- */
  if (getToken()) {
    api("/api/me").then(function (me) {
      if (me && me.id) {
        user = me;
        if (me.freshToken) setToken(me.freshToken); /* 滑动续期：活跃访问自动延长登录态 */
      } else setToken("");
      renderNav();
      refreshUnread();
      readyResolve();
    }).catch(function () { renderNav(); readyResolve(); });
  } else {
    document.addEventListener("DOMContentLoaded", renderNav);
    if (document.readyState !== "loading") renderNav();
    readyResolve();
  }

  window.YZAuth = { get user() { return user; }, ready: ready, requireLogin: requireLogin, open: open, logout: logout, api: api, openProfile: openProfile, openChat: openChat, openChatList: openChatList };
})();
