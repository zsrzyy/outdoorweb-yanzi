# 燕子户外 · Yanzi Outdoor

徒步路线与周末出行的站点。前端是**无构建、无依赖**的纯静态页面，后端是一个 Express 服务，同时托管静态页与 API。

## 页面

| 页面 | 内容 |
|---|---|
| `index.html` | 主页：雪山 Hero、名山挑战（横滑 + 抽屉）、四季专栏、AI 向导 |
| `routes.html` | 路线推荐：搜索、按天数和难度筛选排序、八种徒步风景 |
| `story.html` | 徒步的历程：时间轴叙事 |
| `wall.html` | 留言墙：发布、回声、举报，数据存服务端 SQLite |
| `buddies.html` | 找搭子：发拼队帖、报名 / 退出、帖主看报名名单（需登录） |
| `map.html` | 山河舆图：全国旅游下钻地图，含 AI 攻略 |
| `agent.html` | AI 行程助手（内嵌 `agent/` 前端） |

## 目录

```
public/              静态站点（部署时只需这一层 + server）
  assets/css        style.css     全站设计系统（暗色山野影调，曙橙 #E8703A）
  assets/js         layout.js     导航与页脚统一注入
                    main.js       滚动、菜单、.rv 淡入
                    auth.js       登录态与鉴权请求封装
  map/              山河舆图（独立子站，由 /map.html 路由提供）
server/              Express 服务
  index.js           静态托管 + 登录 / 拼队 / 留言 / AI 中转 / 地图代理
  db.js              SQLite（better-sqlite3）
  env.js .env       密钥加载
agent/               Python 数据代理（12306 车票、和风天气、DeepSeek 转发）
```

## 本地运行

```bash
cd server
npm install
node index.js          # http://localhost:3000
```

`server/` 里已带 `start-node.bat`（带守护循环，进程挂了自动拉起）。

## 密钥配置

所有密钥只放服务端，前端不落 Key。

```bash
cd server
cp .env.example .env   # 然后填入
```

| 变量 | 用途 |
|---|---|
| `YZ_JWT_SECRET` | 登录令牌签名，≥ 32 位随机串 |
| `YZ_PROXY_SECRET` | 数据代理的 HMAC 口令 |
| `DEEPSEEK_KEY` | AI 对话与视觉理解（`deepseek-flash` 支持图片输入） |
| `YZ_MAIL_*` | 邮件验证码通道 |
| `YZ_PROD=1` | 生产模式，缺 JWT 密钥直接拒绝启动 |

`agent/` 另有自己的 `config.txt`（车票、天气的 Key），见 `agent/README.md`。

`.gitignore` 已排除 `server/.env*`、`server/config.json`、`agent/*_key.txt`、`*.db`、`_anchor/` 等，**提交前仍建议跑一次 `git status` 确认**。

## 部署

1Panel + nginx 的完整步骤见 `服务器上线手册.md` 与 `一步一步上线.md`。

生产要点：`YZ_PROD=1`、反向代理时保留真实 IP（限流按 IP 计数）、`public/` 交给 nginx 直出。

## 图片版权

站点摄影图来自原「前端课程报告」项目素材，仅用于本项目演示。
