# bench：可复现的跑分 / Reproducible benchmark

研究方案和结果：[STUDY.md](STUDY.md) · Plan and results in English: [STUDY.en.md](STUDY.en.md)

## 目录里有什么 / What is here

| 路径 / Path | 内容 / Content |
|---|---|
| `sets/suite-v2/` | 50 个任务（5 类 × 10 个实例）和标准答案 `keys/`。由 `gen_suite.py` 生成。 / The 50 tasks (5 families × 10 instances) and the answer keys. Made by `gen_suite.py`. |
| `gen_suite.py` | 任务生成器，同一个种子生成同一套任务。 / Task generator; the same seed gives the same set. |
| `longtask_bench.mjs` | 跑分脚本：每次运行都经过真实的 DSH agent 循环。 / The runner: every run goes through the real DSH agent loop. |
| `agent_guard.mjs` | 限时：被测模型启动的任何脚本最多活 120 秒。 / Time limits: nothing a tested agent starts lives longer than 120 seconds. |
| `grade.py` | 判分。 / Grader. |
| `analyze.py` | 从记录生成报告。只用 Python 标准库。 / Makes the reports from the records. Python standard library only. |
| `plugin-0.6.0-study/` | 跑分当时所用的插件副本（0.6.0）。 / The copy of the plugin that the study ran (0.6.0). |
| `base-qwen4.yml` | 模型配置（本地 OpenAI 兼容服务，端口 8794）。 / Model overlay (a local OpenAI-compatible server on port 8794). |
| `results/main/` | 750 次运行的原始记录、清单、日志、模型服务配置。 / Raw records of the 750 runs, manifests, logs, server config. |
| `results/report.md`, `summary.json`, `report-escalation.md` | 两份报告。 / The reports. |
| `results/none-rc3-pilot/`, `results/smoke-v2/`, `results/smoke-v3/` | 研究文档里披露过的早期试跑。 / Early pilot runs disclosed in the study. |

记录里的本机路径和 Windows 用户名已替换为占位符（`<bench>`、`user`、`<models>`）。 / Local paths and the Windows user name in the records were replaced with placeholders.

## 一、只核对数字（不需要显卡）/ Check the numbers (no GPU)

需要 Python 3.10 或更新。 / Needs Python 3.10 or newer.

```
cd bench
python analyze.py --selftest
python analyze.py results/main --baseline off --arms off,step,keep1note,big,none --primary noindex --fresh 6-10 --out my-report.md --json my-summary.json
python analyze.py results/main --baseline step --arms step,stepnoesc --families ledger40 --out my-report-escalation.md
```

三个输出应当和 `results/` 里的三份文件相同。在 Windows 上是逐字节相同；在 Linux 或 macOS 上 `my-summary.json` 的换行符不同（存档是 CRLF），比较时忽略换行符即可，例如 `diff --strip-trailing-cr`。重新生成任务集时 `keys/` 下的文件同理。 / The three outputs should equal the three stored files. On Windows they are equal byte for byte; on Linux or macOS the line endings of `my-summary.json` differ (the stored file has CRLF), so compare ignoring line endings, for example with `diff --strip-trailing-cr`. The same holds for the files under `keys/` when the task set is generated again.

首页的两张图由 `python docs/img/make_charts.py`（在仓库根目录执行）从 `summary.json` 画出。 / The two charts on the front page are drawn from `summary.json` by `python docs/img/make_charts.py` (run from the repository root).

## 二、重跑 / Run it again

需要 / Needs：

- Windows，DeepSeek Harness 0.3.0-rc.4（跑分用的版本；别的版本结果可能不同）。 / Windows with DeepSeek Harness 0.3.0-rc.4 (the version the study used; other versions may differ).
- Node 24，Python 3.10+。
- 一个 OpenAI 兼容的本地模型服务，4 个并发槽位。按你的服务改 `base-qwen4.yml` 里的地址和模型名。研究用的模型和服务配置见 `results/main/server-config.json` 和 STUDY 第 4 节。 / An OpenAI-compatible local model server with 4 parallel slots. Edit the address and model name in `base-qwen4.yml`. The model and server settings of the study are in `results/main/server-config.json` and section 4 of the study.
- 约 6 小时（RTX 5090 上）。 / About 6 hours (on an RTX 5090).

```
cd bench
node longtask_bench.mjs --set sets/suite-v2 --base base-qwen4.yml --tag rerun --arms off,step,keep1note,big,none --repeats 3 --workers 4 --timeout-min 15 --tasks "ledger_*,lookup_*,missing_*"
node longtask_bench.mjs --set sets/suite-v2 --base base-qwen4.yml --tag rerun --arms off,step,keep1note,big,none,stepnoesc --repeats 3 --workers 4 --timeout-min 15 --tasks "ledger40_*"
node longtask_bench.mjs --set sets/suite-v2 --base base-qwen4.yml --tag rerun --arms off,step,keep1note,big --repeats 3 --workers 4 --timeout-min 15 --tasks "noindex_*"
python analyze.py results/rerun --baseline off --arms off,step,keep1note,big,none --primary noindex --fresh 6-10 --out results/rerun-report.md
```

说明 / Notes：

- 脚本默认测 `plugin-0.6.0-study/`，因为 `step`、`keep1note`、`stepnoesc` 三组用到的设置在 0.6.2 里已经删除。`--plugin ..` 改测当前版本，这时 `step`、`keep1note` 变成和 `off` 一样，`stepnoesc` 只剩"护栏不结束回合"这一点区别。 / The runner tests `plugin-0.6.0-study/` by default, because the arms `step`, `keep1note` and `stepnoesc` use settings that 0.6.2 removed. `--plugin ..` tests the current plugin; then `step` and `keep1note` become the same as `off`, and `stepnoesc` differs only in that the guard never ends the turn.
- 跑分用自己的 DSH 目录（系统临时目录下），不碰你的会话和已安装的插件。 / The benchmark uses a DSH home of its own under the temp folder; your sessions and installed plugins are not touched.
- 可以中断后原样再执行同一条命令：已有记录的运行会被跳过。 / A command can be stopped and run again as it is: runs that already have a record are skipped.
- 模型输出有随机性，重跑的数字不会和本仓库逐次相同；应当比较的是各格的比例和报告里的判定。 / Model output is random, so a rerun will not match run for run; compare the rates per cell and the verdicts in the report.
- 换一套新任务：`python gen_suite.py sets/my-suite 10 <种子>`。 / A fresh task set: `python gen_suite.py sets/my-suite 10 <seed>`.
