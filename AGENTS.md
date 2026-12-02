# AGENTS.md · 燕子户外

给接手这个仓库的 AI 编码代理（或人）看的操作手册。**先读这一份，再读子目录的。**

---

## 这是什么

徒步路线与周末出行站点。前后端分离得很彻底：

```
public/     纯静态站点，无构建、无打包、无前端依赖
server/     Express + better-sqlite3，托管 public/ 并提供全部 API
agent/      Python 数据代理（12306 车票 / 和风天气 / DeepSeek 转发），跑在 127.0.0.1:8899
```

线上形态：nginx → Node(3000) → 静态文件 + API；Python 代理只监听回环，外网不可见。

---

## 硬约束（违反会出事）

1. **前端不加构建步骤。** 没有 webpack / vite / npm 依赖，浏览器直接加载 `.js`。任何需要编译的方案都不许引入。
2. **密钥只放服务端。** `server/.env`、`server/config.json`、`agent/config.txt` 里的值不进前端、不进仓库。前端拿不到任何 Key。
3. **`.env*` / `*.db` / `*_key.txt` / `_anchor/` 永不提交。** 提交前跑 `git status` 看一眼。
4. **不要往 SQLite 塞大图。** 头像走 data URL 且限 350KB；其他图片走文件系统。
5. **改完写中文注释。** 这个库的注释是资产——记录"为什么这么写"（尤其踩过的坑），不是复述代码。

---

## 起服务

```bash
cd server && node index.js        # http://localhost:3000
```

Windows 上优先用 `server/start-node.bat`（带守护循环）。注意 bat 里的 node 是**绝对路径**，`~/.workbuddy/binaries/node/versions/` 下的版本目录会变，路径失效时报 `exit 127`，改一下就行。

`node index.js` 启动后会自己检测 `127.0.0.1:8899`，失联就尝试拉起 `agent/proxy.py`。

---

## 关键文件

| 路径 | 作用 |
|---|---|
| `public/assets/js/layout.js` | **导航与页脚唯一来源**，改菜单只改这里 |
| `public/assets/css/style.css` | 全站设计系统（变量、组件、页面样式都在一个文件） |
| `server/index.js` | 全部路由，单体，4000+ 行 |
| `server/db.js` | 表结构与预编译语句 |
| `agent/proxy.py` | 数据代理，单文件，不引第三方 Web 框架 |

---

## 改动纪律

- **先备份，再改。** 大改前存到 `_anchor/YYYYMMDD-HHMM/`，并在里面写一句回滚方法。
- **只改需要改的。** 这个项目很多逻辑是"踩过坑才这么写"的，看到奇怪的写法先读注释再决定动不动。
- **改前端资源要改版本号。** 页面里是 `style.css?v=1017`、`layout.js?v=1025` 这种形式，改了内容就 +1，否则用户拿到旧缓存。
- **别自作主张删文件。** 不确定用途的先 `grep` 引用，再问。

---

## 常见任务

**加一个页面**
1. 照 `public/wall.html` 的头尾结构写（详见 `public/AGENTS.md`）
2. `layout.js` 的 `PAGES` 加一项
3. `sitemap.xml` 加一条
4. 底部记得引 `main.js`，否则 `.rv` 元素全部 `opacity:0` 看不见

**加一个接口**
1. 写进 `server/index.js`，按现有分区放，别新建文件
2. 需要登录就挂 `auth` 中间件
3. 前端用 `YZAuth.api(path, opts)` 调，它会自动带 `Authorization`

**改导航 / 页脚**
只动 `public/assets/js/layout.js` 的 `PAGES` 和 `foot()`，改完升版本号。

---

## 已知的坑

| 现象 | 原因 |
|---|---|
| 页面标题区一片空白 | `.rv` 类靠 `main.js` 的 IntersectionObserver 加 `.on`，漏引 main.js 就永远 `opacity:0` |
| AI 接口返回 429 | `floodCheck` 限流：同 IP **每 3 秒 1 次、每天 100 次**。这是被刷空额度后加的，不要放宽 |
| `double-click` 打开 HTML 页面报错 | `file://` 下接口全废，`layout.js` 会自动跳 `localhost:3000` |
| 后台服务莫名 `exit 127` | node 不在稳定 PATH，用绝对路径启动 |
| 地图页 404 | `/map.html` 是**路由**，实际文件是 `public/map/index.html` |

---

## 不要做的事

- 不引入 React / Vue / Tailwind / 任何构建工具
- 不把 `public/` 拆成"src → dist"
- 不为了一处样式新建 css 文件，写进 `style.css` 对应分区
- 不在前端硬编码任何密钥、口令、内网地址
- 不在 `server/index.js` 里 `console.log` 密钥或用户手机号
