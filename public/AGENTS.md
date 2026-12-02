# AGENTS.md · public/（静态站点）

无构建、无打包、无前端依赖。浏览器直接加载，改完刷新就生效。

---

## 页面模板

每个页面都是同一套骨架，**照抄现成的改**，别自己发明结构：

```html
<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>页面名 · 燕子户外</title>
  <meta name="description" content="...">
  <link rel="canonical" href="https://yanziwangyou.com/xxx.html">
  <!-- og: / twitter: 一套，照 wall.html 抄 -->

  <link rel="stylesheet" href="assets/fonts/fonts.css">
  <link rel="stylesheet" href="assets/css/style.css?v=1017">
  <link rel="icon" type="image/svg+xml" href="data:image/svg+xml,...">
  <script src="assets/js/layout.js?v=1025"></script>   <!-- head 里 -->
</head>
<body class="xxx-page">

<div class="sentinel"></div>
<div id="yz-nav"></div><script>YzLayout.nav();</script>

<main>
  <section class="page-hero">…</section>
  <section class="wrap">…</section>
</main>

<div id="yz-foot"></div><script>YzLayout.foot();</script>

<script src="assets/js/main.js?v=1007"></script>        <!-- 底部，必须有 -->
<script src="assets/js/xxx.js?v=1"></script>
</body>
</html>
```

`main.js` 必须有：导航滚动的 `--nav-t`、移动端菜单、`.rv` 淡入都靠它。

---

## 设计系统

全站在 `style.css` 顶部的 `:root` 里，**不要另起变量**。

```css
--bg: #0a0e0c          /* 页面底 */
--bg-2: #0f1512        /* 次级底 */
--card: #121a16        /* 卡片 */
--ink: #ece7dc         /* 主文字 */
--ink-dim: #9aa39b     /* 次要 */
--ink-faint: #7d867f   /* 弱化（已调到 4.5:1）*/
--accent: #e8703a      /* 曙橙，全站唯一强调色 */
--serif: "Noto Serif SC"   标题
--sans: "Space Grotesk" + 中文回退   正文
```

规则：**只有一个强调色**。不要再造第二个品牌色。圆角固定：卡片 20px、输入 12px、按钮全圆。

---

## 现成组件

| 类 | 用途 |
|---|---|
| `.wrap` | 内容容器，max-width 1280 + 响应式左右留白 |
| `.page-hero` | 内页页首，自带导航高度补偿和橙色光晕 |
| `.ghost-bg` | 页首超大的描边幽灵字，放右侧 |
| `.btn` / `.btn-primary` / `.btn-ghost` | 按钮 |
| `.chip` / `.f-chip` | 筛选与标签 |
| `.rv` | 进场淡入，**依赖 main.js** |
| `.section` / `.sec-head` | 区块与区块标题 |

---

## JS 规范

```js
/* 中文说明：这个文件干什么、为什么这么写 */
(function () {
  "use strict";
  var x = 1;                 // 用 var，不用 let/const 混搭
  function foo() { … }
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", boot);
  } else { boot(); }
})();
```

- **IIFE + `"use strict"`**，不污染全局
- 全局只挂载必要的一个对象：`YzLayout`、`YZAuth`
- 不用 ES module（`import/export`）——没有打包器
- `async/await` 可以用，但接口调用优先走 `YZAuth.api()`（Promise 风格）
- 选择器用原生 `querySelector`，不引 jQuery

---

## 调接口

```js
YZAuth.api("/api/messages", { method: "POST", body: JSON.stringify({ text: text }) })
  .then(function (res) { if (res.error) { … } })
  .catch(function () { /* 网络错误 */ });
```

`YZAuth.api` 自动加 `Content-Type` 和 `Authorization: Bearer <token>`，直接返回 `res.json()`。

需要登录态：

```js
YZAuth.requireLogin(function () { /* 登录后才执行 */ });
YZAuth.user          // { id, phone(脱敏), nick_name, ava_color, avatar } 或 null
YZAuth.ready         // Promise，登录态就绪
```

---

## 子目录

| 目录 | 说明 |
|---|---|
| `assets/css/` | 只有 `style.css`。**样式都写这里**，按 `/* ---- 分区 ---- */` 组织 |
| `assets/js/` | `layout.js` 导航页脚、`main.js` 交互、`auth.js` 登录 |
| `assets/img/` | 摄影图，按用途命名（`route-*.jpg`、`season-*.jpg`） |
| `map/` | 山河舆图子站，**独立**的一套 JS/CSS/字体，由 `/map.html` 路由提供 |
| `agent/` | AI 行程助手的前端，`vendor/` 里的 SDK 不要动 |

`public/map/` 是自成一体的小应用：`echarts` + 自己的路由 + 自己的样式，别把它的规则套到主站，也别把主站的 `style.css` 混进去。

---

## 检查清单（提交前）

- [ ] 新页面在 `layout.js` 的 `PAGES` 里有入口
- [ ] 底部引了 `main.js`
- [ ] 改过的 css/js 版本号 +1
- [ ] `sitemap.xml` 有对应条目
- [ ] 390px 宽度下没有横向滚动
- [ ] 标题层级只有 `<h1>` 一个，其余 `h2/h3`
- [ ] `alt`、`aria-label` 有，装饰性元素 `aria-hidden="true"`
