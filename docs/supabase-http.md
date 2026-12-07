# Supabase HTTP 可选模式

当前为 **API-only** 实现，现有前端仍使用本地密码、cookie、全量列表及其他本地 API，尚不兼容此模式。默认启动继续使用本地 LibraryStore。本实现仅经 mock 远端 fetch 的 HTTP 集成测试验证，**未完成真实 Supabase 环境验收**。

命令行启动可显式设置 `LIBRARY_MODE=supabase`、`SUPABASE_URL`、`SUPABASE_PUBLISHABLE_KEY`；缺少配置或模式拼写错误会拒绝启动，不回退本地。默认 `LIBRARY_MODE=local`。不要设置管理员密钥；这里不接收用户访问令牌，令牌仅随每次 API 请求提供。现有前端只显示云端界面未接入提示。

也可通过程序调用显式启用：

```js
import { createApp } from '../server.mjs';
const { server, store } = await createApp({
  supabase: {
    origin: 'https://your-project.supabase.co',
    publishableKey: 'sb_publishable_example',
    // fetchImpl: globalThis.fetch, // 可选；同时用于 Auth 和 REST
    // timeoutMs: 10000, // 可选；1–10000 毫秒，每次远端操作分别计时
  },
});
// 此模式下 store === null
server.listen(3000, '127.0.0.1');
```

只接受 Supabase 项目根 origin 和 publishable key；配置错误导致启动失败。不要传 service-role / secret key。应用同源地址可通过现有 `options.origin` 指定；它与 `supabase.origin`（远端项目地址）不同。

Supabase 模式启动时不实例化或 load 本地 LibraryStore，也不读取或写入本地 library / analysis 文件。远端失败、空结果及未实现路由都不会回退到本地。静态前端资源仍可提供，但其业务交互尚不兼容。

所有 API 请求都需要 `Authorization: Bearer <access-token>`；唯一例外是缺少此请求头的 `GET /api/session`，返回 `200 { authenticated:false, mode:'supabase' }`。有效 token 先经 `/auth/v1/user` 验证，再以**同一个 token**请求数据库 REST API。没有跨请求缓存，也不接受本地登录 cookie 作为凭证。

支持的路由（现有 `/library` 前缀规则仍适用）：

- `GET /api/session`：有效 token 返回 `{ authenticated:true, mode:'supabase' }`。不返回配置、token 或 `authorized` 字段。错误 token 返回 401；远端认证拒绝也可能返回 403。
- `GET /api/entries?limit=50&cursor=<uuid>`：limit 是 1–100 的整数；cursor 可省略。直接返回适配器结果 `{ entries, nextCursor, hasMore }`。短页的 `hasMore` 为 `null`，不能当作全库完整性证明。
- `GET /api/entries/:uuid`：返回 `{ entry }`；RLS 过滤后的空结果返回 404（不存在或不可见）。
- `POST /api/entries`：需要同源 `Origin` 和 `application/json`；沿用 5 MiB JSON 请求上限。正文为适配器支持的原文字段，不允许注入 owner、id、hash 或 revisions；成功返回 201 `{ entry }`。
- `PUT /api/entries/:uuid`：需要同源 `Origin` 和 `application/json`；沿用 5 MiB JSON 请求上限。正文为适配器支持的原文字段。适配器先读取当前版本，字段有变化时把上一版快照追加进 `revisions`，再以乐观条件（`updated_at` 相等）写入；并发冲突返回 409，请求者应刷新后重试。成功返回 200 `{ entry }`。

- `POST /api/import/preview`：需要同源 `Origin` 和 `application/json`；正文为原文字段数组或 `{version:1,entries:[...]}` 导出对象。适配器校验并对照现有条目去重（正文 hash 或来源 URL 相同），返回 `{total,accepted,duplicates,items}`。
- `POST /api/import`：同上正文；只写入去重后的新条目，`{version:1}` 完整导出对象会保留原 id、时间戳与修订历史。返回 `{imported,duplicates,entries}`。
- `GET /api/export`：返回 `{version:1,exportedAt,entries}`（完整库，含修订历史），带 `Content-Disposition` 附件头。
- `GET /api/topics`：返回 `{topics:[{name,count}]}`。`POST /api/topics/rename`（同源 Origin）把 `from` 主题重命名/合并为 `to`，返回 `{from,to,affected}`。
- `GET /api/profile`：返回带原文引用的主题统计画像（computeProfile）。
- `GET /api/analysis`：返回 `{enabled,model,analyzing,analysis,stale}`。`POST /api/analysis`（同源 Origin）选择 1–30 篇 `entryIds` 并同意发送，调用外部 AI，结果存入 `library_analyses` / `library_analysis_inputs`。

其余本地 API 在云端不适用：`POST /api/login`、`POST /api/logout`、`DELETE /api/entries/:uuid` 及其他未列出的路径 / 方法，经过 Bearer 验证后明确返回 501；缺少或无效 Bearer 时优先返回认证错误。

Auth 成功只证明身份，**不能证明此人是图书馆 owner**。数据访问范围及写入许可完全由 Supabase 数据库 RLS 决定；空列表并不证明 owner 身份，也不证明可写。部署前必须独立配置并验收表结构、RLS 和实际用户权限。

错误只返回固定安全信息，不转发远端正文或异常中的凭证：缺少 / 无效 token 或远端 401 → 401；远端 403 → 403；网络、格式及其他远端异常 → 502；超时 → 504。无效输入 / 分页 / UUID 为 400，同源检查为 403，JSON 类型 / 大小限制为 415 / 413。远端不可见的单条记录为 404；乐观并发冲突（修订目标已被更新）为 409。

验证命令：`npm test`。新增 HTTP 测试覆盖认证、token 同值透传、分页、读取、新建、Origin、体积限制、固定错误映射和本地文件隔离；原有后端测试继续验证默认本地模式。mock 结果不能替代真实 Supabase 的 RLS 验收。
