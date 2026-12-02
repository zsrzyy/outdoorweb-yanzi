# 全程在 1Panel 面板里上线（不用 SSH）

> 服务器：YOUR_SERVER_IP · 1Panel
> 目标：`http://YOUR_SERVER_IP:8081` 能打开，AI 能回答

---

# ⚡ 最快路径：三步搞定（推荐先用这个）

不想折腾 Nginx 就用这个模式：**让 Node 自己监听 8081**，完全跳过 1Panel 建站。
好处是步骤最少；代价是没有 HTTPS（用 IP 访问本来也没证书），以后要上域名再切。

### 第 1 步 · 上传解压
1Panel「文件」→ `/opt` → 上传 `yanzi-outdoor-deploy.zip` → 右键「解压」
→ 点进 `yanzi-outdoor`，确认 `agent` `public` `server` 三个目录并列。

### 第 2 步 · 计划任务跑一条命令
「计划任务」→「创建任务」→ 类型 **Shell 脚本** → 周期 **手动执行** → 脚本内容：

```bash
cd /opt/yanzi-outdoor && WEB_PORT=8081 bash install.sh
```

保存 → 列表点「执行」→ 等 1~2 分钟 → 点「日志」。

**看到这四行就成功了：**

```
✓ 网站首页        200
✓ 天气转发        200
✓ 源码不外泄      404
✓ 数据代理        ok
```

### 第 3 步 · 放行端口
阿里云控制台 → 实例 → 安全组 → 入方向 → 添加 `TCP 8081`，源 `0.0.0.0/0`。

**完成。** 浏览器打开 `http://YOUR_SERVER_IP:8081`。

---

> 下面的内容是「Nginx 反代模式」，只有当你以后要给网站绑域名、上 HTTPS 时才需要。
> 想先跑起来的话，看完上面三步就够，可以跳过。

---

> **Nginx 模式的前提说明**：这个网站不是静态站，它要跑两个后台进程（Node + Python）。
> 1Panel 没有「一键启动 Node 项目」的通用按钮，但有 **计划任务** 可以执行 shell 脚本
> —— 效果和 SSH 完全一样，只是换成面板点。
> 唯一必须离开面板的一步是 **放行端口**，那在阿里云控制台做，1Panel 管不到云防火墙。

---

# 第 1 步 · 上传并解压

1. 左侧点 **「文件」**
2. 顶部地址栏输入 `/opt` 回车
3. 右上角 **「上传」** → 选 `yanzi-outdoor-deploy.zip` → 等进度条走完（38.7 MB）
4. 列表里找到这个 zip → 点右侧 **「更多」→「解压」**（或右键 → 解压）
5. 解压完出现 `yanzi-outdoor` 文件夹，**点进去**

**确认里面长这样（三样并列）：**

```
📁 agent
📁 public
📁 server
📄 install.sh
📄 一步一步上线.md
📄 服务器上线手册.md
```

> ⚠️ 如果点进去还有一个 `yanzi-outdoor` 文件夹（套了两层），
> 全选里面的内容 → 剪切 → 回到上一层 → 粘贴，把多余的那层删掉。
> **这层结构错了，后面整站会 404。**

---

# 第 2 步 · 用「计划任务」跑安装

这一步替代了原来的「装依赖 + 生成密钥 + 配服务 + 启动」。

1. 左侧点 **「计划任务」**（图标是个钟表）
2. 右上角 **「创建任务」**
3. 按下面填：

| 字段 | 填什么 |
|---|---|
| 任务名称 | `燕子户外-初始化` |
| 任务类型 | **Shell 脚本** |
| 执行周期 | **手动执行** |
| 脚本内容 | 见下方 |

4. 在「脚本内容」框里粘贴这一整行：

```bash
cd /opt/yanzi-outdoor && CORS_ORIGIN=http://YOUR_SERVER_IP:8081 bash install.sh
```

5. 点 **「确认」** 保存
6. 回到任务列表，找到 `燕子户外-初始化`，点右侧 **「执行」**
7. 等 30 秒~2 分钟（第一次要装依赖），然后点 **「日志」** 看结果

**日志里应该看到（从上往下）：**

```
>>> 1/7  检查目录结构
    ✓ /opt/yanzi-outdoor 结构正确
>>> 2/7  检查运行时
    ✓ node v20.x.x  →  /usr/bin/node
    ✓ python 3.10.x  →  /usr/bin/python3
>>> 3/7  安装 Node 依赖
    ✓ 依赖安装完成
    ✓ better-sqlite3 可加载
>>> 4/7  准备密钥文件 .env
    ✓ 已生成 YZ_JWT_SECRET
    ✓ 已生成 YZ_PROXY_SECRET
>>> 5/7  安装两个系统服务
>>> 6/7  等待启动并检查进程
    yanzi-web      active
    yanzi-proxy    active
>>> 7/7  自检
    ✓ 网站首页        200
    ✓ 天气转发        200
    ✓ 源码不外泄      404
    ✓ 数据代理        ok
```

看到 `active` 和四个 `✓` 就成功了。

## 日志报错怎么办

| 日志里出现 | 原因 | 怎么修 |
|---|---|---|
| `找不到 /opt/yanzi-outdoor/server/index.js` | 第 1 步结构套错层 | 回第 1 步把内容上移一层 |
| `没装 Node` | 服务器没 Node | 见下方「补装 Node」 |
| `Node 版本太低` | 低于 18 | 同上 |
| `npm ci 失败` | 缺编译工具 | 再建一个计划任务跑 `apt install -y build-essential python3`，然后重跑初始化任务 |
| `System has not been booted with systemd` | **1Panel 跑在容器里**，计划任务进不到宿主机 | 见下方「计划任务跑不到 systemd」 |
| `yanzi-web 没起来` 并打印一堆日志 | 多半是 .env 或依赖 | 把那段日志发我 |

### 补装 Node（如果日志说没装）

再建一个计划任务，脚本内容：

```bash
curl -fsSL https://deb.nodesource.com/setup_20.x | bash - && apt install -y nodejs unzip
```

执行完再跑一次 `燕子户外-初始化`。

### 计划任务跑不到 systemd

如果日志出现 `System has not been booted with systemd as init system`，说明你这台
1Panel 是 Docker 方式部署的，计划任务在容器内执行，看不到宿主机的 systemd。

这种情况下改用 1Panel 的 **「终端」**（左侧菜单里，图标是 `>_`）：
它开的是宿主机 shell，在里面对话框粘贴 `cd /opt/yanzi-outdoor && bash install.sh` 回车即可。
效果和 SSH 一样，只是窗口在面板里。

> 如果面板里找不到「终端」入口，在浏览器地址栏直接打开
> `http://YOUR_SERVER_IP:8090/terminal` 也能进。

---

# 第 3 步 · 填 DeepSeek Key

第 2 步的日志里会有一行黄字 `DEEPSEEK_KEY 还没填`。现在补上。

**不用命令行，用面板的文本编辑器：**

1. 左侧 **「文件」** → 进入 `/opt/yanzi-outdoor/server/`
2. 找到 **`.env`** 文件
   （**看不到就是隐藏文件被过滤了**：把右上角的文件类型筛选切到「全部」，
   或点列表右上角的「显示隐藏文件」开关；1Panel 一般默认隐藏以 `.` 开头的文件）
3. 点它右侧 **「编辑」**
4. 找到这一行：

```
DEEPSEEK_KEY=
```

改成（把 key 粘在等号后面，**不要加引号、不要留空格**）：

```
DEEPSEEK_KEY=sk-你从本机D盘那个.env里复制过来的key
```

5. 点 **「保存」**

**然后重启服务让它生效**：再建一个计划任务，脚本内容：

```bash
systemctl restart yanzi-web && sleep 3 && systemctl is-active yanzi-web
```

执行 → 日志里看到 `active` 就行。

> 这个 `重启服务` 的任务建议**保留在列表里**，以后改完 `.env` 或改了后端代码，点一下执行就重启了。

---

# 第 4 步 · 创建反向代理网站

1. 左侧 **「网站」**
2. 右上角 **「创建网站」**
3. 按下表填：

| 字段 | 填什么 |
|---|---|
| 类型 | **反向代理** ← 千万别选静态网站 |
| 主域名 | `YOUR_SERVER_IP:8081` |
| 代理地址 | `http://127.0.0.1:3000` |
| 分组 / 备注 | 随便或留空 |

4. 点 **「确认」**

列表里出现 `YOUR_SERVER_IP:8081`，状态「已启动」。

> **如果提示「域名格式不正确」**：
> 主域名先填 `YOUR_SERVER_IP` 建站，建好后进 → **「配置」→「网站目录」/「端口」**，
> 把监听端口改成 `8081` 再保存。

---

# 第 5 步 · 改 Nginx 配置（AI 流式必需）

不改这步，AI 回答会一直转圈，最后一次性蹦出一大段。

1. 网站列表里，点 `YOUR_SERVER_IP:8081` 右侧 **「配置」**
2. 左侧选 **「配置文件」**
3. 找到 `location / { ... }` 这一块，把**整块**替换成：

```nginx
location / {
    proxy_pass http://127.0.0.1:3000;
    proxy_http_version 1.1;
    proxy_set_header Host $host;
    proxy_set_header X-Real-IP $remote_addr;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $scheme;

    proxy_buffering off;
    proxy_cache off;
    proxy_read_timeout 300s;
}
```

4. 点 **「保存」**（面板会自动 reload，不用手动重载）

> **保存后如果网站变 502**：说明 Node 没跑起来，去「计划任务」执行一次
> `systemctl status yanzi-web` 看状态。
> **如果面板报语法错误**：多半是粘的时候多带了 `}`，点「配置文件」旁的「历史」回滚重来。

---

# 第 6 步 · 放行 8081 端口（唯一要离开面板的一步）

**这一步在阿里云控制台，不在 1Panel。**

1. 登录 https://ecs.console.aliyun.com
2. 实例列表 → 找到这台服务器 → 点实例 ID
3. 左侧 **「安全组」** → 点安全组 ID → **「配置规则」**
4. **「入方向」→「手动添加」**：

| 字段 | 填 |
|---|---|
| 目的 | `8081/8081` |
| 源 | `0.0.0.0/0` |
| 协议 | `TCP` |
| 描述 | 燕子户外 |

5. 保存

> **8899 绝对不要加。** 那是给本机用的数据代理端口，开到公网等于把
> 天气/车票/AI 的调用额度送人。

---

# 第 7 步 · 验收

浏览器打开：

```
http://YOUR_SERVER_IP:8081
```

## 挨个点一遍

| 检查 | 操作 | 通过标准 |
|---|---|---|
| 首页 | 打开 | 有雪山大图和「燕子户外」标题 |
| 路线页 | 点导航「路线」 | 看到 **17 条**路线卡，每行都排满 |
| 路线详情 | 点任一张卡 | 右侧滑出介绍，有「值得走的理由」「关键信息」 |
| 地图 | 点「山河舆图」 | 中国地图能显示，点省份能下钻 |
| 留言墙 | 点「留言墙」 | 页面能开（发帖要先配短信，见下） |
| **AI 流式** | 点「AI 行程助手」，问「五台山明天天气怎么样」 | **文字一个字一个字往外蹦**，且给出真实温度 |
| AI 车票 | 问「徐州到南京的高铁有哪些」 | 列出真实车次和时刻 |

> AI 回答如果是「顿一下然后整段蹦出来」，说明第 5 步的 `proxy_buffering off` 没生效。
> AI 如果报「通道未配置密钥」，说明第 3 步的 Key 没填好或没重启。

---

# 面板里怎么做日常操作

1Panel 没有 systemd 的图形管理界面，所以下面这些都用「计划任务」执行。
**建议建一次就留着**，以后点「执行」即可。

## 看网站日志（排错必用）

任务类型 Shell 脚本，内容：

```bash
journalctl -u yanzi-web -n 60 --no-pager
```

执行后点「日志」看。

## 看代理日志（天气/车票查不到时）

```bash
journalctl -u yanzi-proxy -n 60 --no-pager
```

## 重启网站（改完 .env 或后端代码）

```bash
systemctl restart yanzi-web && systemctl is-active yanzi-web
```

## 查看两个进程是否活着

```bash
systemctl is-active yanzi-web yanzi-proxy
```

两个都输出 `active` 就正常。

> 只改了 `public/` 里的页面（HTML/CSS/图片）**不用重启**，
> 浏览器按 `Ctrl + F5` 强刷就生效。

---

# 现在的限制（不是 bug）

## 注册 / 发帖 / 留言还用不了

`server/config.json` 里短信通道是 `console` 模式 —— 验证码只打印在服务器日志里，
真实用户收不到。要开放注册，得在阿里云开通短信服务，然后：

1. 「文件」→ 编辑 `/opt/yanzi-outdoor/server/config.json`
2. 把 `"smsProvider": "console"` 改成 `"aliyun"`
3. 填 `accessKeyId` / `accessKeySecret` / `signName` / `templateCode`
4. 用「重启网站」任务重启

在此之前，**留言墙、找搭子都是只能看不能发**，这是预期的。

## 数据库是空的

包里故意没带你本机的 `yanzi.db`（里面有测试帖子）。想灌官方示例内容，
建一个计划任务跑：

```bash
cd /opt/yanzi-outdoor/server && node seed.js
```

---

# 整体结构（记住这个就不会晕）

```
浏览器 → http://YOUR_SERVER_IP:8081
   ↓
1Panel 建的 Nginx 站（第 4、5 步）  ← 负责对外、改配置
   ↓  转发到本机 3000
Node  server/index.js   ← 页面 + 登录 + 留言 + 找搭子 + AI
   ↓  天气/车票请求内部转发
Python agent/proxy.py   ← 只监听 127.0.0.1:8899，外网看不到
```

两个进程都由 systemd 管着（第 2 步装的），**服务器重启会自动起来**，不用手动拉。
