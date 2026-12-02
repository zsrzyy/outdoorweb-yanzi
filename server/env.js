/* 轻量 .env 加载器：把 server/.env 里的键值对读进 process.env。
   不引第三方依赖（dotenv），Node 18+ 也能用。
   规则：
     - 已存在的 process.env 变量优先，不被 .env 覆盖（部署时的真实环境变量优先）
     - 支持 # 注释、空行、export KEY=VALUE 前缀
     - 引号包裹的值自动去引号
   环境变量名统一用 YZ_ 前缀，与 config.json 里的非敏感配置分离。 */
'use strict';
const fs = require('fs');
const path = require('path');

function loadEnv(file) {
  const f = file || path.join(__dirname, '.env');
  let raw;
  try { raw = fs.readFileSync(f, 'utf8'); } catch (e) { return; }
  raw.split(/\r?\n/).forEach((line) => {
    const s = line.trim();
    if (!s || s.charAt(0) === '#') return;
    const m = s.match(/^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/);
    if (!m) return;
    const key = m[1];
    let val = m[2].trim();
    /* 去尾部注释（仅当值未被引号包裹时） */
    if (val.charAt(0) !== '"' && val.charAt(0) !== "'") {
      const hash = val.indexOf(' #');
      if (hash >= 0) val = val.slice(0, hash).trim();
    }
    /* 去引号 */
    if ((val.charAt(0) === '"' && val.charAt(val.length - 1) === '"' && val.length > 1) ||
        (val.charAt(0) === "'" && val.charAt(val.length - 1) === "'" && val.length > 1)) {
      val = val.slice(1, -1);
    }
    if (!process.env[key]) process.env[key] = val;
  });
}

module.exports = { loadEnv };
