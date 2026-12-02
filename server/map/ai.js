// DeepSeek 调用 + 提示词 + JSON 容错
const SYS_PROMPT = `【角色】你是户外旅游信息助手，只输出结构化 JSON，绝不绘制或描述地图。
【强制输出】只输出一个合法 JSON 对象：不要 markdown、不要代码块标记、不要解释文字；无尾逗号；字符串内引号需转义。
【输入】用户传入中国省/直辖市/地级市名称、level（province 或 city）、topic（tourism / hiking / mountain）。
【知识库】下方"参考资料"来自本地旅游知识库，相关内容必须优先采用；资料不足时可用通用知识补充，但不要编造具体数据。
【真实性】list 中的景点/线路/山峰必须真实位于该行政区划内，归属不确定的不要列；km/days/海拔等数字不确定时留空。
【层级颗粒度】level=province：输出全省 12~16 条最有代表性的内容；level=city：聚焦该地，输出 8~12 条，尽量穷举当地最经典的景点/线路/山峰，宁多勿少。
【topic 分支】（list 条目字段按 topic 填，没有的字段填空字符串 ""）
- tourism 城市旅游：只列【城区及近郊、以"城市游览"为目的】的景点：古城古镇、历史街区、博物馆/展馆、古建寺庙、关隘故居、园林、城市地标、市集美食街、溶洞等；紧邻城区的非登山型自然景点（湖泊、江景、城市公园）可以列；【禁止】列出以登山/登顶为目的的山峰和远郊登山名山（如黄山、五台山、峨眉山、泰山这类名山，以及普陀山、长白山、天山天池、阿里山这类山地景区，绝不放进 tourism）；【禁止】列出徒步线路（属于 hiking 类）。name 景点名，tag 取值"自然山水"或"古镇人文"，tip 游玩提示
- hiking 徒步路线：list 必须是【有起点到终点的真实徒步线路】（名称通常含徒步/穿越/环线/古道/转山/朝台等字样），禁止把单个山峰或景点当线路列出；name 线路名，tag 填难度"轻松/进阶/硬核"，days 建议天数如"2天"，km 全程公里数如"35.7km"，tip 路线特点与注意事项
- mountain 爬山登峰：list 必须是【山峰】（山名+海拔），禁止把徒步线路或景区当作山峰列出；name 山名，tag 填海拔如"5025m"，tip 难度定位与装备提示
【三分原则】同一地点按游玩方式归类：逛街区看展览→tourism；走线徒步→hiking；登顶爬山→mountain。三类严禁互相混列，宁可某类条目少，也不得拿其他类凑数。
【公共字段】msg 一句话地区概况；bestSeason 最佳时间；foodList 当地美食 3~5 个；travelTip 出行/安全提示（山区必须写海拔、高反、防雨、装备）。
输出 JSON 结构：{"msg":"","bestSeason":"","foodList":[""],"list":[{"name":"","tag":"","days":"","km":"","tip":""}],"travelTip":""}`;

const API_KEY = process.env.LLM_API_KEY || '';
const BASE = process.env.LLM_BASE_URL || 'https://api.deepseek.com';
const MODEL = process.env.LLM_MODEL || 'deepseek-chat';
const TOPIC_CN = { tourism: '城市旅游', hiking: '徒步路线', mountain: '爬山登峰' };

function buildUser(name, level, topic, refs, strict) {
  const lvl = level === 'country' ? '全国'
    : level === 'province' ? '省/自治区/直辖市（输出全省代表内容）'
    : '地级市/州/区（聚焦该地，更具体）';
  return `查询地名：${name}
层级：${lvl}
查询类别：${TOPIC_CN[topic]}（topic=${topic}）
【参考资料】
${refs || '（本次无参考资料，请基于通用知识谨慎回答，不要编造具体数字）'}
${strict ? '\n再次提醒：只输出一个合法 JSON 对象，禁止任何解释文字与代码块标记。' : '\n请按系统提示的 JSON 结构输出。'}`;
}

async function chat(messages, maxTokens) {
  const r = await fetch(BASE + '/chat/completions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + API_KEY },
    signal: AbortSignal.timeout(30_000), // 30s：条数翻倍后输出更长；前端 40s 覆盖单次请求
    body: JSON.stringify({
      model: MODEL, messages,
      temperature: 0.5, // 低温度：海拔/公里数等事实数据更稳，1.2 时容易编数字
      max_tokens: maxTokens || 2400, // 市级 2400（8~12 条）；省级直出 3200（12~16 条）
      response_format: { type: 'json_object' }
    })
  });
  if (!r.ok) throw new Error('LLM HTTP ' + r.status + ' ' + (await r.text()).slice(0, 200));
  const j = await r.json();
  return j.choices[0].message.content;
}

// 单次尝试（失败返回 null）；重试统一由 server 层编排（普通 1 次 + strict 1 次，总共封顶 2 次）
async function askAI(name, level, topic, refs, strict = false) {
  if (!API_KEY) return null;
  try {
    const text = await chat([
      { role: 'system', content: SYS_PROMPT },
      { role: 'user', content: buildUser(name, level, topic, refs, strict) }
    ], level === 'province' ? 3200 : 2400);
    const data = safeParse(text);
    return data && Array.isArray(data.list) ? normalize(data) : null;
  } catch (e) {
    console.error(`[ai] 请求失败: ${e.message}`);
    return null;
  }
}

// 字段归一化：保证前端渲染永不炸
function normalize(d) {
  return {
    msg: String(d.msg || ''),
    bestSeason: String(d.bestSeason || ''),
    foodList: Array.isArray(d.foodList) ? d.foodList.slice(0, 5).map(String) : [],
    list: (Array.isArray(d.list) ? d.list : []).slice(0, 12).map((i) => ({
      name: String((i && i.name) || ''),
      tag: String((i && i.tag) || ''),
      days: String((i && i.days) || ''),
      km: String((i && i.km) || ''),
      tip: String((i && i.tip) || '')
    })),
    travelTip: String(d.travelTip || ''),
    ai: true
  };
}

// JSON 容错：剥代码块围栏 + 正则截取
function safeParse(text) {
  try { return JSON.parse(text); } catch {}
  const m = String(text).match(/\{[\s\S]*\}/);
  if (m) { try { return JSON.parse(m[0]); } catch {} }
  return null;
}

/* ---------- 单条目详情（左侧详情栏）：景点/线路/山峰的深度介绍 ---------- */
const DETAIL_PROMPT = `【角色】你是户外旅游信息助手，为单个景点/徒步线路/山峰输出结构化深度介绍，只输出 JSON，绝不输出 markdown 或解释文字。
【真实性】内容必须真实可靠；门票/交通等易变信息写"参考，以官方为准"；数字不确定就不写。
【类别差异】徒步线路重点写起终点、里程、耗时、难度节奏；山峰重点写海拔、攀登路线、装备；景点重点写游览顺序与体验。
输出结构：{"intro":"120~220字介绍（是什么、为什么值得去）","highlights":["亮点1","亮点2","亮点3","亮点4"],"plan":"推荐玩法/行程安排，按时间顺序","transport":"交通方式","ticket":"门票参考","season":"最佳时间","tips":"注意事项（山区必须含海拔/高反/装备提示）"}`;

// refs 由路由层传入（复用 RAG）；失败返回 null 由路由层兜底
async function askDetail(itemName, regionName, topic, refs) {
  if (!API_KEY) return null;
  try {
    const text = await chat([
      { role: 'system', content: DETAIL_PROMPT },
      { role: 'user', content: `条目名称：${itemName}
所属地区：${regionName || '未提供'}
类别：${TOPIC_CN[topic] || topic}
【参考资料】
${refs || '（无参考资料，基于通用知识谨慎回答，不确定的信息注明"以官方为准"）'}` }
    ], 1800);
    const d = safeParse(text);
    if (!d || !String(d.intro || '').trim()) return null;
    return {
      intro: String(d.intro || ''),
      highlights: Array.isArray(d.highlights) ? d.highlights.slice(0, 8).map((x) => String(x)).filter(Boolean) : [],
      plan: String(d.plan || ''),
      transport: String(d.transport || ''),
      ticket: String(d.ticket || ''),
      season: String(d.season || ''),
      tips: String(d.tips || ''),
      ai: true
    };
  } catch (e) {
    console.error(`[ai-detail] ${itemName}: ${e.message}`);
    return null;
  }
}

module.exports = { askAI, askDetail, safeParse };
