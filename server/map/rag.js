// 轻量 RAG：knowledge/*.md -> keywords 命中 + 分块关键词打分 -> Top3 参考资料注入提示词（零依赖）
const fs = require('fs');
const path = require('path');

const DIR = path.join(__dirname, 'knowledge');
const TOPIC_WORDS = {
  tourism: ['旅游', '景点', '美食', '古城', '人文'],
  hiking: ['徒步', '线路', '穿越', '步道', '露营'],
  mountain: ['登山', '山峰', '海拔', '雪山', '攀登']
};

let docs = null;

function load() {
  docs = [];
  for (const f of fs.readdirSync(DIR)) {
    if (!f.endsWith('.md')) continue;
    const raw = fs.readFileSync(path.join(DIR, f), 'utf8');
    const kwLine = (raw.match(/^keywords:(.+)$/m) || [, ''])[1];
    const keywords = kwLine.split(/[,，]/).map((s) => s.trim()).filter(Boolean);
    const chunks = [];
    for (const part of raw.split(/\n(?=## )/)) {
      const t = part.trim();
      if (!t || t.startsWith('keywords:')) continue;
      const title = (t.match(/^## (.+)$/) || [, ''])[1].trim();
      chunks.push({ title, text: t });
    }
    docs.push({ file: f, keywords, chunks });
  }
  console.log(`[rag] 知识库加载 ${docs.length} 篇文档 / ${docs.reduce((a, d) => a + d.chunks.length, 0)} 个分块`);
}

function collect(q, topic, budget, out) {
  if (!q || budget <= 120) return;
  const tw = TOPIC_WORDS[topic] || [];
  // 1) 文档级打分：关键词命中优先，topic 相关性加权
  const hit = docs
    .map((d) => {
      let s = 0;
      for (const k of d.keywords) if (q.includes(k) || k.includes(q)) s += 10;
      for (const w of tw) if (d.keywords.includes(w)) s += 0.5;
      return { d, s };
    })
    .filter((x) => x.s > 0)
    .sort((a, b) => b.s - a.s)
    .slice(0, 3);

  // 2) 命中文档内按分数取最多 2 个分块（同篇的景点/徒步内容不再只漏 1 段）
  for (const { d } of hit) {
    const ranked = d.chunks
      .map((c) => {
        let cs = 0;
        if (c.text.includes(q)) cs += 5;
        for (const w of tw) if (c.text.includes(w)) cs += 1;
        return { c, cs };
      })
      .sort((a, b) => b.cs - a.cs)
      .filter((x) => x.cs > 0)
      .slice(0, 2);
    for (const { c } of ranked) {
      if (budget <= 120) return;
      const text = c.text.length > 650 ? c.text.slice(0, 650) + '…' : c.text;
      if (out.some((x) => x.includes(text.slice(0, 80)))) continue; // 市级/省级命中文档去重
      budget -= text.length;
      out.push(text);
    }
  }
}

function retrieve(name, topic, extraName) {
  if (!docs) load();
  // 地名归一：只剥结尾的行政区划后缀（杭州 keeps 杭州；张家界 keeps 张家界；旧写法会把"杭州"砍成"杭"）
  const strip = (s) => String(s).replace(/(维吾尔自治区|壮族自治区|回族自治区|特别行政区|自治区|自治州|地区|盟|省|市|州|区|县)$/, '');
  const out = [];
  collect(strip(name), topic, extraName ? 1600 : 2000, out); // 主查询参考资料
  if (extraName) collect(strip(extraName), topic, 500, out); // 所属省份文档作为补充（市级生成质量提升）
  return out.join('\n\n---\n\n');
}

module.exports = { retrieve };
