# Personal Library of Thoughts · 思想藏书室

私人思想档案应用。当前首版支持所有者登录、原文手动录入（含元数据与保存后自动分析）与修订、JSON 导入预览和去重、全文筛选、主题浏览与重命名/合并、纵向时间线（年月分组、缩放、多篇对比）、仪表盘式思想画像（维度雷达、逐篇维度评分、维度随时间的演变、见解演变、相互关联与认知体系，含重新分析与增量分析/已分析标记）、带引用的主题统计、主题随时间的演变、原文配图上传与展示（本地文件存储 / 云端 Supabase 存储，每篇最多 9 张）及备份导出。无第三方运行依赖。

完整分期方案见 [PLAN.md](PLAN.md)。尚未完成微信自动浏览归档。本机离线窗口截图/OCR工具已验证运行，但未能确认本人朋友圈页面；采集核心已实现，尚未连接桌面驱动。AI 模块可配置启用（DeepSeek 等 OpenAI 兼容接口），已用真实服务在 48 篇文章（现公众号 22 篇 + 旧公众号 Danielxzx 26 篇）上跑通画像/主题/思想变化/相互关联/认知体系，待用户确认画像准确度；未配置时仅显示主题统计与主题随时间的演变（逐年分布，非 AI 推断）。

## 当前接入状态

- 本地模式：原有密码登录与JSON存储，支持修订、导入、备份和可选AI。
- 云端模式：设置 `LIBRARY_MODE=supabase`、`SUPABASE_URL`、`SUPABASE_PUBLISHABLE_KEY` 显式启用。已有邮箱密码登录、分页阅读、新建与带修订历史的编辑，以及导入预览与导入、备份导出、主题统计与重命名、画像与 AI 分析（结果写入 Supabase `library_analyses` / `library_analysis_inputs` 表）；仅页面内存保存访问令牌，刷新需重新登录。参见 [云端界面](docs/cloud-ui.md) 与 [HTTP接口](docs/supabase-http.md)。
- Supabase权限：隔离PostgreSQL16的RLS测试通过，真实项目（Antemundane）已部署验收：建表迁移与 Auth 账号已就绪，匿名访问被 RLS 拒绝（401），48 篇已迁移。参见 [设置与验证](docs/supabase-setup.md)。
- 自动同步 SQL：`supabase/migrations/` 下新增或修改的迁移文件，由 GitHub Actions（[Sync Supabase SQL](.github/workflows/supabase-migrate.yml)）在推送到 `main` 时自动执行到 Supabase，无需再手动粘贴 SQL Editor；需在仓库 Settings → Secrets and variables → Actions 配置 `SUPABASE_DB_URL`（Supabase 控制台 Connect → Session pooler URI）。工作流会先在一次性 PostgreSQL 上重放全部迁移做预演，通过后才对线上执行本次变更的文件。
- 微信：仅有采集状态机与本机截图/OCR工具，未接通真实自动浏览。**把已有文章搬进来的具体做法见 [微信内容导入指南](docs/wechat-import-guide.md)**；朋友圈自动采集（爬虫）的可行性与计划见 [朋友圈采集设计](docs/moments-crawler.md)。参见 [开源调研](docs/wechat-open-source-research.md) 和 [采集契约](docs/capture-contract.md)。
- 主站：已核实为 Astro 静态 GitHub Pages，无 Node 运行时。集成决策为独立 Node 服务置于隐藏 URL，主站零改动、不加导航入口。参见 [主站集成](docs/main-site-integration.md)、[部署边界](docs/deployment.md) 与 [隐藏子域部署](docs/deploy-hidden-subdomain.md)。

## 本地运行

需要 Node.js 22 或更新版本。

```sh
npm start
```

访问 http://127.0.0.1:3000/library/ 。未配置密码时，启动终端会显示本次生成的随机密码；它不会写进仓库。重启后临时密码与登录会话失效。不要分享启动日志。

可通过进程环境配置 `OWNER_PASSWORD` 和 `SESSION_SECRET`（长随机字符串）。应用不会自动读取 `.env`；可使用自己的环境管理器或 `node --env-file=.env server.mjs`。仓库提供 [`.env.example`](.env.example) 模板，复制为 `.env` 后填写即可（`.env` 已被 Git 忽略）。不要在聊天或提交中放入实际凭据。逐步图文说明见 [AI 密钥配置指南](docs/ai-setup.md)。

```sh
npm test
```

## 数据导入

在“导入与备份”中选择 JSON 文件或粘贴数组，点击检查预览，再确认导入。

```json
[
  {
    "title": "格式示例，非作者真实文章",
    "body": "在这里放入完整原文。",
    "sourceType": "moments",
    "sourceUrl": "",
    "publishedAt": "2024-05-01",
    "topics": ["自我与成长", "选择与行动"]
  }
]
```

`sourceType` 可选 `wechat`（公众号）、`moments`（朋友圈）、`note`（手记）。日期未知时传空字符串。每批最多 500 条且请求不超过 5 MiB。正文相同或来源 URL 相同会被视为重复；格式错误时整批不写入。正文按纯文本呈现，不执行 HTML。

数据默认保存在 `data/library.json`，已由 Git 忽略。文件以原子替换方式保存，每次编辑保留旧版本。单进程运行，勿让多个实例同时写同一文件。当前无磁盘加密，请使用受保护的本机账户或加密磁盘。

导出会含完整原文和修订历史。将完整导出对象导入空库时，会保留条目 ID、时间戳与修订历史；测试已验证往返一致。仅导入其中的 entries 数组会作为普通新材料处理，不保留身份和历史。单批仍受 500 条及 5 MiB 限制，超过限制的库需直接备份数据文件；当前界面尚不支持大型备份分片恢复。请保留独立原始备份。

## 部署与主站接入

默认 `HOST=127.0.0.1`、`PORT=3000`、`BASE_PATH=/library`。监听非本机地址必须同时设置 `OWNER_PASSWORD` 与 `SESSION_SECRET`。生产部署另设 `NODE_ENV=production`，确保反向代理 HTTPS；生产 cookie 为 Secure，无法用于普通 HTTP 登录。`APP_ORIGIN` 必须设为真实站点 origin（如 `https://your-domain.example`，不含路径），写操作拒绝不同 Origin。

把主站 `/library/` 代理至该进程并保留路径即可；应用不需要主站导航入口。服务进程和数据文件都应位于可信环境，持久化数据目录，设置离线备份。仅静态 GitHub Pages 无法运行此服务；如主站为 Pages，需选择有服务端能力的托管及域名路由方案后再集成。

所有内容 API（包括导出、主题、统计）都在服务端检查会话。静态资源只允许显式白名单；数据文件不通过静态目录提供。响应设置 no-store、noindex 和 CSP。登录有频率限制，写请求需同源 Origin。此版本为单所有者口令认证，未实现多用户或密码找回。

## 尚待完成

- 主站地址、仓库与部署服务已核实；采用隐藏子域托管，已上线 https://personal-library-of-thoughts.onrender.com/library（密码登录，入口不在导航栏），见 [主站集成](docs/main-site-integration.md) 与 [Render 部署](docs/render-deploy.md)。
- 已导入现公众号「光年以外的残骸」22 篇历史文章与旧公众号 Danielxzx 26 篇（共 48 篇，均已迁移至 Supabase 云端 `imported:48`；本地 `data/library.json` 未提交 Git）；朋友圈材料仍待录入。
- 主题层级（父子分类）、附件/OCR、人工批注。
- 真实 AI 服务已在 48 篇上本地与云端分别跑通（deepseek-chat），待用户确认画像准确度；分析多版本保存与人工审核仍待实现。

## 可选 AI 分析

在服务端设置 `AI_ENDPOINT`（OpenAI 兼容服务的 base URL 或 chat/completions URL）、`AI_API_KEY`、`AI_MODEL` 后启用。DeepSeek 示例：`AI_ENDPOINT=https://api.deepseek.com/v1`、`AI_MODEL=deepseek-chat`（不要用 `deepseek-reasoner`，它不支持本程序所需的 JSON 输出模式）。凭据仅留在服务端。画像页首次分析需勾选同意发送，才会请求外部服务。分析采用增量方式，没有篇数上限：新增或修改过的文章发送全文，已分析过的文章只发送「压缩上下文」（上一次分析产出的、带原文引用的结构化结论）与全部文章的标题清单；也可在画像页手动勾选任意文章，强制 AI 重新全文阅读。每次分析结束都会用新结论更新压缩上下文；画像各分支（主题、见解演变、画像观察、思想变化、盲点、相互关联、认知体系）跨批次累积合并、证据去重，历史文章始终保留，不会被最新一批冲掉。所有观察均作为未经人工确认的推断展示，原文引用必须逐字匹配。画像包含按来源分离的三套五维能力评分（雷达图，0–100 分）——个人手记（思想深度、自我觉察、逻辑连贯性、表达真诚度、反思与成长）、公众号文章（思想深度、论证严密性、语言表达、结构逻辑、批判与反思）、朋友圈（情感真实度、自我觉察、生活洞察、记录细腻度、心境延续性）；逐篇维度评分（打开原文可见每篇独立的五维得分）与维度随时间的演变（五维评分按发布时间连成的折线）、分主题的见解演变时间线、盲点/张力、相互关联（原文间互为印证的关系，至少引用两篇）与认知体系（对作者整体知识结构的概括）；画像与相互关联至少引用两篇，思想变化至少引用两个不同日期的原文。连载分节标记（如「未完待续」）会被视为分节记号而非未完成。引用存在并不能证明推断正确，需要人工阅读核对。

最新分析保存在被 Git 忽略的 `data/analysis.json`。源文内容变化会标记结果过期；保存文章时勾选自动分析会触发一次增量分析（新文章进全文、旧文章用压缩上下文）。当前只保留最新一次结果，备份分析需单独复制该文件。摘要、主题、维度评分、思想变化、相互关联与认知体系已在 48 篇真实文章上用 DeepSeek 跑通（云端最新一次为 deepseek-chat），但引用与归类质量仍需人工阅读核对。
- 正式生产环境的浏览器验收、备份恢复及运维配置。

真实文本与分析结果不要提交到公开 GitHub 仓库。隐藏入口并不等于访问控制。
