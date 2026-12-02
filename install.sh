#!/usr/bin/env bash
# ============================================================
# 燕子户外 · 服务器初始化脚本
# 作用：安装依赖 + 生成密钥 + 装好两个系统服务 + 自检
# 对应《一步一步上线.md》的第 4、5、6 步
#
# 用法（首次）：
#   cd /opt/yanzi-outdoor
#   bash install.sh
#
# 用法（指定访问地址，推荐）：
#   CORS_ORIGIN=http://YOUR_SERVER_IP:8081 bash install.sh
#
# 重复运行是安全的：已存在的东西不会重复装。
# ============================================================
set -uo pipefail

# 非交互环境（1Panel 计划任务的日志里）不输出颜色码，否则会显示一堆 \033[32m
if [ -t 1 ]; then
  C_OK=$'\033[32m'; C_NO=$'\033[31m'; C_WARN=$'\033[33m'; C_T=$'\033[1;36m'; C_R=$'\033[0m'
else
  C_OK=''; C_NO=''; C_WARN=''; C_T=''; C_R=''
fi

APP_DIR="${APP_DIR:-/opt/yanzi-outdoor}"
# WEB_PORT=3000（默认）：Node 只监听本机，前面挂 Nginx 反代
# WEB_PORT=8081 等公网端口：Node 直接对外，不需要 Nginx（最省事的模式）
WEB_PORT="${WEB_PORT:-3000}"
SVC_WEB="yanzi-web"
SVC_PROXY="yanzi-proxy"
ENV_FILE="$APP_DIR/server/.env"

say()  { printf '\n%s>>> %s%s\n' "$C_T" "$*" "$C_R"; }
ok()   { printf '    %s✓%s %s\n' "$C_OK" "$C_R" "$*"; }
warn() { printf '    %s!%s %s\n' "$C_WARN" "$C_R" "$*"; }
die()  { printf '\n%s✗ %s%s\n\n' "$C_NO" "$*" "$C_R"; exit 1; }

# ---------- 0. 前置检查 ----------
[ "$(id -u)" = "0" ] || die "请用 root 运行：sudo bash install.sh"

say "1/7  检查目录结构"
for d in server public agent; do
  [ -d "$APP_DIR/$d" ] || die "找不到 $APP_DIR/$d —— 部署包没解压对，public/ 与 server/ 必须是兄弟目录"
done
[ -f "$APP_DIR/server/index.js" ] || die "找不到 $APP_DIR/server/index.js"
[ -f "$APP_DIR/agent/proxy.py" ]  || die "找不到 $APP_DIR/agent/proxy.py"
ok "$APP_DIR 结构正确"

say "2/7  检查运行时"
NODE_BIN="$(command -v node || true)"
PY_BIN="$(command -v python3 || true)"
[ -n "$NODE_BIN" ] || die "没装 Node。先执行：curl -fsSL https://deb.nodesource.com/setup_20.x | bash - && apt install -y nodejs"
[ -n "$PY_BIN" ]   || die "没装 python3。先执行：apt install -y python3"
NODE_MAJOR="$("$NODE_BIN" -p "process.versions.node.split('.')[0]")"
[ "$NODE_MAJOR" -ge 18 ] || die "Node 版本太低（$("$NODE_BIN" -v)），本站在 18 及以上才能跑"
ok "node $("$NODE_BIN" -v)  →  $NODE_BIN"
ok "python $("$PY_BIN" -V 2>&1 | awk '{print $2}')  →  $PY_BIN"

say "3/7  安装 Node 依赖"
cd "$APP_DIR/server" || die "进不去 $APP_DIR/server"
if [ -f node_modules/better-sqlite3/package.json ]; then
  ok "node_modules 已存在，跳过（要重装就删掉 node_modules 再跑）"
else
  echo "    正在 npm ci（首次 30 秒~2 分钟，请等）..."
  npm ci --omit=dev || die "npm ci 失败。若报 gyp/prebuild 错误，先跑：apt install -y build-essential python3，再重试"
  ok "依赖安装完成"
fi
"$NODE_BIN" -e "require('better-sqlite3')" 2>/dev/null \
  || die "better-sqlite3 加载失败。执行 apt install -y build-essential python3 后重跑本脚本"
ok "better-sqlite3 可加载"

say "4/7  准备密钥文件 .env"
if [ ! -f "$ENV_FILE" ]; then
  cp "$APP_DIR/server/.env.example" "$ENV_FILE" || die "复制 .env.example 失败"
  ok "已从 .env.example 创建 .env"
else
  ok ".env 已存在，只补齐缺失项"
fi

set_kv() { # $1=key $2=value
  if grep -q "^$1=" "$ENV_FILE"; then
    sed -i "s|^$1=.*|$1=$2|" "$ENV_FILE"
  else
    printf '%s=%s\n' "$1" "$2" >> "$ENV_FILE"
  fi
}
# 只在这两个密钥为空或太短时才生成，避免每次重跑把已有登录态弄失效
gen_if_empty() {
  local cur
  cur="$(grep "^$1=" "$ENV_FILE" | head -1 | cut -d= -f2- || true)"
  if [ ${#cur} -lt 32 ]; then
    set_kv "$1" "$(openssl rand -hex 32)"
    ok "已生成 $1"
  else
    ok "$1 已存在，保持不变"
  fi
}
gen_if_empty YZ_JWT_SECRET
gen_if_empty YZ_PROXY_SECRET
set_kv YZ_PROD 1
ok "YZ_PROD=1（生产模式）"
set_kv PORT "$WEB_PORT"
ok "PORT=$WEB_PORT（Node 监听端口）"

# CORS：优先用命令行传入，否则若还是 localhost 就警告
if [ -n "${CORS_ORIGIN:-}" ]; then
  set_kv YZ_CORS_ORIGIN "$CORS_ORIGIN"
  ok "YZ_CORS_ORIGIN=$CORS_ORIGIN"
else
  CUR_CORS="$(grep '^YZ_CORS_ORIGIN=' "$ENV_FILE" | head -1 | cut -d= -f2- || true)"
  if [ -z "$CUR_CORS" ] || echo "$CUR_CORS" | grep -q '127.0.0.1\|localhost'; then
    warn "YZ_CORS_ORIGIN 还是本地地址。上线后请手动改成实际访问地址，例如："
    warn "  sed -i 's|^YZ_CORS_ORIGIN=.*|YZ_CORS_ORIGIN=http://YOUR_SERVER_IP:8081|' $ENV_FILE"
  else
    ok "YZ_CORS_ORIGIN=$CUR_CORS"
  fi
fi

DS_KEY="$(grep '^DEEPSEEK_KEY=' "$ENV_FILE" | head -1 | cut -d= -f2- || true)"
if [ ${#DS_KEY} -lt 10 ]; then
  warn "DEEPSEEK_KEY 还没填 —— 网站能开，但 AI 回答会报「AI 通道未配置密钥」"
  warn "填法：nano $ENV_FILE  找到 DEEPSEEK_KEY= 改成 sk-开头的真 key，再跑 systemctl restart $SVC_WEB"
else
  ok "DEEPSEEK_KEY 已配置（${DS_KEY:0:6}…）"
fi
chmod 600 "$ENV_FILE"
ok "已把 .env 权限收紧为 600"

say "5/7  安装两个系统服务"

PROXY_SECRET="$(grep '^YZ_PROXY_SECRET=' "$ENV_FILE" | head -1 | cut -d= -f2- || true)"
[ -n "$PROXY_SECRET" ] || die "读不到 YZ_PROXY_SECRET，请检查 $ENV_FILE"

# 5.1 Python 数据代理
cat > "/etc/systemd/system/$SVC_PROXY.service" <<EOF
[Unit]
Description=Yanzi Outdoor data proxy (Python)
After=network.target

[Service]
Type=simple
WorkingDirectory=$APP_DIR/agent
Environment=YANZI_HOST=127.0.0.1
Environment=YANZI_PORT=8899
Environment=YZ_PROXY_SECRET=$PROXY_SECRET
Environment=DEEPSEEK_KEY=$DS_KEY
ExecStart=$PY_BIN proxy.py
Restart=always
RestartSec=3
User=root

[Install]
WantedBy=multi-user.target
EOF
ok "已写入 $SVC_PROXY.service"

# 5.2 Node 网站本体
cat > "/etc/systemd/system/$SVC_WEB.service" <<EOF
[Unit]
Description=Yanzi Outdoor web (Node)
After=network.target

[Service]
Type=simple
WorkingDirectory=$APP_DIR/server
EnvironmentFile=$ENV_FILE
ExecStart=$NODE_BIN index.js
Restart=always
RestartSec=3
User=root

[Install]
WantedBy=multi-user.target
EOF
ok "已写入 $SVC_WEB.service"

systemctl daemon-reload
systemctl enable --now "$SVC_PROXY" "$SVC_WEB" >/dev/null 2>&1
ok "已设为开机自启并启动"

say "6/7  等待启动并检查进程"
sleep 5
W="$(systemctl is-active "$SVC_WEB" 2>/dev/null || true)"
P="$(systemctl is-active "$SVC_PROXY" 2>/dev/null || true)"
printf '    %-14s %s\n' "$SVC_WEB" "$W"
printf '    %-14s %s\n' "$SVC_PROXY" "$P"
if [ "$W" != "active" ]; then
  echo
  warn "$SVC_WEB 没起来，最近 30 行日志："
  journalctl -u "$SVC_WEB" -n 30 --no-pager
  die "请按上面的日志修，修好后重跑本脚本"
fi
if [ "$P" != "active" ]; then
  echo
  warn "$SVC_PROXY 没起来，最近 30 行日志："
  journalctl -u "$SVC_PROXY" -n 30 --no-pager
  warn "代理挂了网站还能开，但 AI 查不到天气和车次"
fi

say "7/7  自检"
B="http://127.0.0.1:$WEB_PORT"
code_web="$(curl -s -o /dev/null -w '%{http_code}' "$B/index.html" || echo 000)"
code_wx="$(curl -s -o /dev/null -w '%{http_code}' "$B/weather?loc=%E4%BA%94%E5%8F%B0%E5%B1%B1" || echo 000)"
health="$(curl -s http://127.0.0.1:8899/health 2>/dev/null | head -c 60 || true)"
src1="$(curl -s -o /dev/null -w '%{http_code}' "$B/server/index.js" || echo 000)"
src2="$(curl -s -o /dev/null -w '%{http_code}' "$B/agent/config.txt" || echo 000)"

chk() { # $1=描述 $2=实际 $3=期望
  if [ "$2" = "$3" ]; then printf '    %s✓%s %-28s %s\n' "$C_OK" "$C_R" "$1" "$2"
  else printf '    %s✗%s %-28s %s（期望 %s）\n' "$C_NO" "$C_R" "$1" "$2" "$3"; fi
}
chk "网站首页" "$code_web" "200"
chk "天气转发" "$code_wx" "200"
chk "源码不外泄 /server" "$src1" "404"
chk "密钥不外泄 /agent" "$src2" "404"
if echo "$health" | grep -q '"ok": *true'; then
  printf '    %s✓%s %-28s ok\n' "$C_OK" "$C_R" "数据代理 /health"
else
  printf '    %s✗%s %-28s %s\n' "$C_NO" "$C_R" "数据代理 /health" "$(echo "$health" | head -c 40)"
fi

if [ "$WEB_PORT" = "3000" ]; then
cat <<EOF

────────────────────────────────────────────────────────
 服务器内部已经跑起来了。剩下三步在面板/控制台里做：

 1) 1Panel → 网站 → 创建网站
      类型：反向代理
      主域名：你的域名或 IP:端口
      代理地址：http://127.0.0.1:3000

 2) 该站 → 配置 → 配置文件 → 在 location / { } 里加上
      proxy_buffering off;
      proxy_cache off;
      proxy_read_timeout 300s;
    （不加这三行，AI 回答会卡到最后一坨吐出来）

 3) 阿里云控制台 → 安全组 → 入方向 → 放行对应端口

 常用命令：
   journalctl -u $SVC_WEB   -n 50 --no-pager     网站日志
   journalctl -u $SVC_PROXY -n 50 --no-pager     代理日志
   systemctl restart $SVC_WEB                    改完 .env 后重启

 配置文件位置：$ENV_FILE
────────────────────────────────────────────────────────
EOF
else
cat <<EOF

────────────────────────────────────────────────────────
 ✅ Node 已直接监听 $WEB_PORT 端口，不需要 Nginx，也不需要建站。

 现在只剩一件事：

   阿里云控制台 → 安全组 → 入方向 → 手动添加
       目的端口：$WEB_PORT/$WEB_PORT    协议：TCP    源：0.0.0.0/0

 放行后用浏览器打开：

       http://YOUR_SERVER_IP:$WEB_PORT

 常用命令：
   journalctl -u $SVC_WEB   -n 50 --no-pager     网站日志
   journalctl -u $SVC_PROXY -n 50 --no-pager     代理日志
   systemctl restart $SVC_WEB                    改完 .env 后重启

 配置文件位置：$ENV_FILE
────────────────────────────────────────────────────────
EOF
fi
