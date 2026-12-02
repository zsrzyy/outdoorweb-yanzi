/* 初始示例帖（与页面离线兜底一致）
   C8：示例帖统一挂在「燕子户外」官方账号下，不再是 user_id 为空的孤儿帖；
   上线清库见 agent/部署说明.txt【9】 */
const { stmts, db } = require('./db');

const OFFICIAL_PHONE = '10000000000';

function officialUserId() {
  let u = db.prepare('SELECT id FROM users WHERE phone = ?').get(OFFICIAL_PHONE);
  if (!u) {
    const info = db.prepare('INSERT INTO users (phone, nick_name) VALUES (?, ?)').run(OFFICIAL_PHONE, '燕子户外');
    u = { id: info.lastInsertRowid };
    console.log('已创建官方账号 ' + OFFICIAL_PHONE + '（id=' + u.id + '）');
  }
  return u.id;
}

const seeds = [
  ['垭口的风', '五台山 · 大朝台', '10 月中', 3, 1, '慢节奏 · 爱拍照', '两天大朝台，想找节奏差不多、能一起等云开的搭子。', '示例帖 · 未开放报名', 'assets/img/route-wutai.png'],
  ['半两', '雨崩', '11 月初', 2, 1, '重装 · 冰湖线', '重装走雨崩，缺一个背得动帐篷的队友，费用 AA，行程已做好。', '示例帖 · 未开放报名', 'assets/img/route-yubeng.png'],
  ['Momo走山', '腾格里沙漠', '10 月下旬', 4, 2, '轻装露营 · 看星星', '三日徒步穿越，已有两人，想凑满一队看沙漠银河。', '示例帖 · 未开放报名', 'assets/img/route-tengger.jpg'],
  ['老树', '乌孙古道', '明年 6 月', 2, 0, '重装穿越 · 长线', '筹划一年的乌孙，招有长线经验的队友，先行踩点中。', '示例帖 · 未开放报名', 'assets/img/route-wusun.png'],
  ['Lynn', '南太行', '10 月中', 2, 1, '摄影 · 挂壁公路', '想拍挂壁公路和云海，找不赶时间的摄影搭子。', '示例帖 · 未开放报名', 'assets/img/route-taihang.jpg'],
  ['阿柴', '贡嘎西南坡', '10 月下旬', 3, 2, '徒步 · 温泉', '冷嘎措看贡嘎倒影，行程轻松，适合第一次上高原的朋友。', '示例帖 · 未开放报名', 'assets/img/route-gongga.jpg'],
  ['木南', '喀纳斯', '9 月底', 2, 1, '轻装 · 秋色', '赶最后一波金秋，徒步+区间车混合走法，边走边拍。', '示例帖 · 未开放报名', 'assets/img/route-kanas.jpg'],
  ['南屿', '泸沽湖环湖', '10 月上旬', 4, 1, '环湖 · 慢骑', '徒步环湖五天，不赶路，每天走一半留一半给湖。', '示例帖 · 未开放报名', 'assets/img/route-lugu.jpg']
];

const uid = officialUserId();
const ins = stmts.createPost;
const count = stmts.listPosts.all().length;
if (count === 0) {
  for (const s of seeds) {
    ins.run({ user_id: uid, nick: s[0], route: s[1], when_text: s[2], need_count: s[3], joined_count: s[4], style_tags: s[5], note: s[6], contact: s[7], img: s[8] });
  }
  console.log('已灌入 ' + seeds.length + ' 条示例帖（挂官方账号）');
} else {
  console.log('已有 ' + count + ' 条帖子，跳过灌入');
}
