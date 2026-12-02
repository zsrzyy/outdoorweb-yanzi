# 评测与轨迹

改完代码先跑这个，全绿再上线。

## 跑

```bash
python agent/evals/run_eval.py          # 30 条用例，不打网络，2 秒内跑完
python agent/evals/run_eval.py -k 缓存    # 只跑名字/描述含"缓存"的
python agent/evals/run_eval.py -v        # 失败时打堆栈

python agent/evals/live_smoke.py         # 真连 12306，慢、会被限流，手动跑
python agent/evals/run_model_eval.py     # 测提示词还听不听话（调 DeepSeek，几分钱）
```

## 两个文件的区别

| 文件 | 出网 | 耗时 | 什么时候跑 |
|---|---|---|---|
| `run_eval.py` | 否（全部打桩） | 0.05s | 每次改完代码 |
| `run_model_eval.py` | 是（DeepSeek） | 20-40s | 改完 SYSTEM_PROMPT 或工具描述 |
| `live_smoke.py` | 是（真连 12306） | 1-3 分钟 | 怀疑线上链路挂了 |

## 三层各测什么

- `run_eval.py` —— **数据层**：查票逻辑、别名、缓存、分段。不打网络，可以天天跑。
- `run_model_eval.py` —— **模型层**：改了提示词之后，模型还会不会在该调工具的时候调工具。
  它直接从前端 `app.js` 里抽真实的 `SYSTEM_PROMPT` 和 `AGENT_TOOLS`，所以提示词一改，评测自动跟着变。
- `live_smoke.py` —— **链路层**：真实 12306 还通不通。

`live_smoke.py` 里被 12306 限流算 **跳过**，不算失败——那是环境问题，不是代码坏了。

## 加一条用例

往 `run_eval.py` 里加个函数，再把它放进 `CASES` 列表就行：

```python
@need_stations
def t_我的新用例():
    """一句话说明这条在防什么"""
    a, b = code_of("徐州"), code_of("济南")
    net = Net().add(a, b, [row("K48", "1", a, b, "03:08", "07:39", "04:31")]).install()
    try:
        res = proxy.query_tickets("徐州", "济南", D_LATER, record=False)
        assert res.get("ok"), "期望 ok"
    finally:
        net.restore()
```

`Net` 的用法：`add(fc, tc, rows)` 模拟有车，`block(fc, tc)` 模拟被风控，
不配就当作"该线路确实无直达"。`Fetch(data)` 用来测缓存层（替换真正的 12306 请求）。

## 轨迹

每次数据调用会在 `agent/trace.jsonl` 追加一行：

```json
{"ts":"2026-10-17 20:10:07","ev":"tickets","from":"徐州","to":"济南","date":"2026-10-20",
 "ok":true,"count":125,"src":"12306","cached":true,"refDate":"2026-10-18",
 "transfers":0,"split":false,"ms":39991,"err":""}
```

用户说"答不出来"的时候：

```bash
tail -20 agent/trace.jsonl
grep '"ok": false' agent/trace.jsonl | tail -10
grep 徐州 agent/trace.jsonl | tail -5
```

重点看四个字段：`ok`（成没成）、`cached`/`refDate`（是不是用了本地库）、
`split`/`transfers`（走了哪条兜底）、`ms`（卡了多久）。
