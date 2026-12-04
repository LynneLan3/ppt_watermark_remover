# P1 未受信任 PDF 处理隔离 — 实现与隔离预览报告

- 日期：2026-12-05（CST）
- 仓库：`LynneLan3/ppt_watermark_remover`
- 分支：`ppt-isolation-preview`
- 基线：`main` / `68c24f6`
- 实现提交：`9ef2ec0`（本报告随后单独提交）
- **生产部署状态：NOT DEPLOYED（未部署、未触发 Vercel 生产发布、未合并 PR）**

## 1. 授权与权限

| 能力 | 状态 | 说明 |
| --- | --- | --- |
| 本地实现/测试 | 允许，已执行 | 隔离 worktree `/Users/lanling/orca/workspaces/ppt_watermark_remover/ppt-isolation-preview` |
| `git push`（SSH） | 可用 | `git ls-remote origin` 可达；`gh` 已登录 `LynneLan3` |
| 开 PR（`gh`） | 可用 | 仅用于隔离预览审查，不合并 |
| 生产部署 / Vercel 发布 | **未执行** | 按任务约束由主 Bot/Owner 决定 |
| 合并 PR | **未执行** | 任务明确禁止 |

## 2. 可用环境

| 组件 | 版本 |
| --- | --- |
| Node.js | v22.16.0 |
| pnpm | 10.32.0 |
| Python | 3.13.5 |
| PyMuPDF (`fitz`) | 1.24.11 |
| pikepdf | 9.0.0 |
| Next.js | 16.2.4 |
| 平台 | darwin (macOS, arm64) |

Python 依赖在本机可用，因此完成了一次真实引擎的端到端回归；在缺少 PyMuPDF 的环境中，相关 Node 测试会自动 skip。

## 3. 改动摘要（最小 diff）

### 3.1 子进程隔离 / 环境最小化
- `lib/server/python-runner/process.ts`
  - 不再继承 `process.env`；仅白名单透传 `PATH`、`LANG/LC_ALL/LC_CTYPE`、`TZ`、`TMPDIR`，并注入 `HOME`（= 任务临时目录）、`PYTHONUNBUFFERED`、`PYTHONDONTWRITEBYTECODE`、`PYTHONNOUSERSITE`。
  - 固定 `cwd` 到任务临时目录；`killSignal: "SIGTERM"`；超时后 SIGTERM，1s 后 SIGKILL；`detached: false`。
  - stdout/stderr 各限制 1MB，防止恶意输出耗尽内存。
- `lib/server/python-runner/engine.ts`
  - CLI 脚本改为绝对路径；analyze/apply 的 `cwd`/`HOME` 固定为 `temp/jobs/<jobId>`。

### 3.2 文件校验
- `lib/server/api/pdf-content-validation.ts`（Node，上传时，不启动 Python）
  - 读取前 5 字节校验 `%PDF-`；拒绝含 `/Encrypt` 标记的加密 PDF；要求存在 `%%EOF`（截断/畸形拒绝）；限制原始对象 token 数（100k）。
- `engine/python/parsers/pdf_validation.py` + `cli.py`（Python，分析/套用入口，隔离进程内）
  - PyMuPDF 打开后校验：`needs_pass`/`is_encrypted`（加密拒绝）、页数 1..500、`xref_length` ≤ 200k、可解析性。
  - 校验失败输出固定标记 `[pdf-validation] rejected code=...` 并以退出码 2 结束；Node 侧 `classifyRunnerFailure` 映射为 HTTP 400 `validation_error`。
- 保留原有 `.pdf` 扩展名、MIME、非空、≤25MB 校验。

### 3.3 jobId 与路径约束
- `lib/server/temp-storage/paths.ts`
  - `jobId` 必须匹配 UUID 正则；不合法抛 `InvalidJobIdError`。
  - `getTempJobsRoot()` 使用 `path.resolve`；`resolveJobPaths()` 对每个拼接结果执行 `assertPathWithinTempJobs`，要求以 `temp/jobs` 根 + 分隔符开头。
- `lib/server/jobs/repository.ts`
  - `deleteJobFiles` 在 `rm -r` 之前再次校验 jobId 与目标路径。
- 越界/非 UUID 由 `classifyApiError` 映射为 HTTP 400；下载/套用/分析/清理路由都经由 `readJobMetadata → resolveJobPaths`。

### 3.4 输出收敛
- Python 侧：`analysis.sourceFile` 与 report 的 `inputFile/outputFile/planFile` 改为 basename。
- Node 侧：`lib/server/api/sanitize.ts` 递归去除绝对路径；analyze/apply 响应与 analysis/report JSON 下载均经过清洗。
- `apiError` 支持自定义响应头；内部错误消息经 `sanitizeErrorMessage` 去除服务器绝对路径前缀。

### 3.5 限流与并发
- `lib/server/api/rate-limit.ts`
  - 按 IP + 路由的滑动窗口限流；upload/analyze/apply/download/cleanup 分别配额。
  - 并发上限：upload/analyze/apply=2、download=6、cleanup=2；超出返回 429 + `Retry-After`。
  - 校验失败路径不会留下任务目录：analyze/apply 在 `validation_error` 时清理 job。

### 3.6 安全响应头
- `next.config.ts` 对所有路径 `/:path*` 增加：
  - `X-Content-Type-Options: nosniff`
  - `Referrer-Policy: strict-origin-when-cross-origin`
  - `X-Frame-Options: DENY`
  - `Permissions-Policy: camera=(), microphone=(), geolocation=()`
  - `Content-Security-Policy: frame-ancestors 'none'; object-src 'none'; base-uri 'self'`（不限制脚本/样式，避免破坏 Next 运行）

## 4. 明确的限制（未做 = NOT_SUPPORTED / UNAVAILABLE）

- **容器/命名空间/seccomp/只读根/独立用户隔离：NOT_SUPPORTED。** Vercel serverless 运行时无法在此代码内创建真正的沙箱；本次只做进程级能做的控制（最小环境、固定 cwd、超时、输出上限）。
- **网络隔离（禁网）：NOT_SUPPORTED。** Node `spawn` 无法在不借助外部沙箱的情况下禁用子进程网络。
- **`ulimit`/`nice`/cgroup 资源限制：UNAVAILABLE。** 未通过 `sh -c "ulimit ..."` 包装，以避免命令注入；未假装具备内存/CPU 硬限制。
- **限流仅单实例内存态。** serverless 水平扩展下可被跨实例绕过；持久化限流（边缘/KV）为后续项，未实现。
- **`/Encrypt` 与对象 token 是启发式。** 可能漏判（对象流压缩）或极端误判；真正的权威校验在隔离进程内的 PyMuPDF。
- **页数/对象硬上限的取值**（500 页 / 200k xref 对象）为本轮安全默认值，未基于生产真实分布调优。

## 5. 实际执行的命令与结果

```bash
# 依赖
pnpm install --frozen-lockfile            # OK

# 基线（改动前）
pnpm test                                 # 8 files / 17 tests passed
PYTHONPATH=engine/python python3 -m unittest discover -s engine/python/tests -p 'test_*.py'  # 21 tests OK

# 改动后
pnpm lint                                 # 通过（无输出）
pnpm test                                 # 16 files / 42 tests passed
PYTHONPATH=engine/python python3 -m unittest discover -s engine/python/tests -p 'test_*.py'  # 27 tests OK
pnpm build                                # 通过（Next 16.2.4，16 条路由）

# 运行时安全头验证（本地 next start，已结束进程）
PORT=3411 pnpm start
curl -sSI http://127.0.0.1:3411/                    # 5 个安全头存在
curl -sSI http://127.0.0.1:3411/api/temp-jobs/upload # 5 个安全头存在
```

## 6. 用例结果（全部通过）

| 用例 | 覆盖 | 结果 |
| --- | --- | --- |
| 正常 PDF：上传→分析→套用→下载→清理（真实 Python 引擎） | `real-python-flow.test.ts` | PASS |
| 合成单页 PDF 合法性校验 | `test_pdf_validation.py` | PASS |
| `.pdf` 改名的非 PDF 被拒（400，魔数） | `pdf-content-validation.test.ts` | PASS |
| 加密 PDF 被拒 | Node `/Encrypt` + Python `encrypted` | PASS |
| 截断/畸形 PDF 被拒 | Node `%%EOF` + Python `malformed` | PASS |
| 页数/对象数超限被拒 | Python `page_limit`/`object_limit` | PASS |
| 加密/畸形 PDF 失败后无任务残留 | `validation-cleanup.test.ts`、`test_run_analyze_rejects_encrypted_without_residue` | PASS |
| `../` 与非 UUID jobId 被拒（400） | `job-id-path.test.ts` | PASS |
| 下载/清理路径不越界（`path.resolve` 断言） | `job-id-path.test.ts` | PASS |
| API 响应/下载不含绝对路径 | `response-sanitization.test.ts`、真实流程断言 | PASS |
| 安全响应头存在 | `security-headers.test.ts` + 运行时 curl | PASS |
| 突发请求被限流（429 + Retry-After） | `rate-limit.test.ts` | PASS |
| 双产物下载后临时目录清理 | `happy-path-integration.test.ts`、`real-python-flow.test.ts` | PASS |
| 子进程最小环境/固定 cwd/SIGTERM→SIGKILL | `python-process-isolation.test.ts` | PASS |

## 7. 样本与数据卫生

- 未上传任何真实用户文件；回归只使用脚本生成的合成 PDF（运行时生成于系统临时目录）与仓库内既有的合成 fixture。
- 测试产生的 `temp/jobs/*` 在测试内清理；仓库未新增样本产物。
- 运行 Python 测试时被重新生成的 `__pycache__`/fixture 二进制已从工作区还原，不进入提交。

## 8. 未验证项

- 真实 Vercel serverless 环境下的 `cwd`/`TMPDIR` 可写性与 Python 运行时是否随部署打包（本地与现有代码假设一致，未在生产验证）。
- 生产真实并发/滥用流量下的限流效果（仅单测与本地验证）。
- 容器级隔离、禁网、`ulimit` 等未实现（见第 4 节）。
- 未做真实加密/畸形 PDF 的浏览器端全流程手测（仅 API/进程级）。

## 9. 回滚点

- 分支基于 `main@68c24f6`；如需回滚，删除分支或 revert `9ef2ec0`（及本报告提交）即可，无数据库/生产状态变更。

## 10. 部署状态

**NOT DEPLOYED。** 未触发 Vercel 生产部署，未合并 PR，生产站点 `https://www.pptwatermarkremover.com` 未受影响。
