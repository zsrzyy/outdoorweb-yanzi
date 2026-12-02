// 接口封装
let _travelCtl = null; // 当前进行中的攻略请求：切换 tab/地区时主动中止旧的，省 AI 额度

const API = {
  async geo(adcode, full) {
    const r = await fetch(`/map-api/geo/${adcode}?full=${full ? 1 : 0}`);
    if (!r.ok) throw new Error('地图数据加载失败');
    return r.json();
  },
  async travel(payload) {
    if (_travelCtl) _travelCtl.abort(); // 旧请求切走即停
    const ctl = new AbortController();
    _travelCtl = ctl;
    const timer = setTimeout(() => ctl.abort(), 55_000); // 服务端单次 30s、最坏 2×30s；省级聚合秒回
    try {
      const r = await fetch('/map-api/travel', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        signal: ctl.signal
      });
      if (r.status === 429) throw new Error('请求太频繁，请稍后再试');
      if (!r.ok) throw new Error('AI 服务异常');
      return await r.json();
    } catch (e) {
      if (e.name === 'AbortError') throw new Error('AI 请求超时，请稍后重试');
      throw e;
    } finally {
      clearTimeout(timer);
      if (_travelCtl === ctl) _travelCtl = null;
    }
  },
  busy() { return !!_travelCtl; }, // 后台补全刷新前探测：用户请求进行中就不打断
  async detail(payload) {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), 45_000); // 详情单次 30s 上限，45s 封顶
    try {
      const r = await fetch('/map-api/detail', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        signal: ctl.signal
      });
      if (r.status === 429) throw new Error('请求太频繁，请稍后再试');
      if (!r.ok) throw new Error('AI 服务异常');
      return await r.json();
    } catch (e) {
      if (e.name === 'AbortError') throw new Error('详情生成超时，请重试');
      throw e;
    } finally {
      clearTimeout(timer);
    }
  }
};
