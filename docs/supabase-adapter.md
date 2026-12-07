# 独立 Supabase REST 适配器（未接入）

本模块是可测试的独立适配器，不是当前服务端 API 的 Supabase 接入，也不是已经上线的功能。server/public 未切换存储。测试全部使用注入的 mock fetch；没有连接真实 Supabase，测试通过不代表真实数据库、Auth 或 RLS 已通过验证。数据库迁移仍须独立审查与部署。

```js
import { createSupabaseClient } from '../lib/supabase-client.mjs';
const client = createSupabaseClient({
  origin: 'https://PROJECT.supabase.co',
  publishableKey: 'sb_publishable_...',
  accessToken: userSession.access_token,
  fetch: globalThis.fetch,
});
const page = await client.listEntries({ limit: 50 });
const entry = await client.getEntry('00000000-0000-4000-8000-000000000001');
const created = await client.createEntry({ title: '标题', body: '原文', topics: [] });
```

配置只接受 HTTPS origin；localhost、127.0.0.1、[::1] 可用 HTTP 本机测试。禁止路径、query、fragment 和 URL 凭据。publishableKey 必须使用 `sb_publishable_` 前缀，旧 anon JWT 不属于本模块的配置合同。不接受 service-role/secret key；accessToken 是用户会话令牌。JWT payload 的本地解码仅拒绝明显的 `role: service_role`，不验证签名、有效期或身份，绝不能作为鉴权。真正的访问控制由 Supabase 验证令牌及数据库 default auth.uid()、allowlist 和 RLS 执行。本地检查无法识别任意伪装的凭据，部署者仍必须提供正确的用户令牌。

提供的方法：

- `listEntries({limit = 50, cursor})`：limit 为 1–100。按唯一 UUID `id.asc` 排序，cursor 是上页最后一条 UUID，下一页使用 `id=gt.UUID`。请求 limit+1 条，返回 `{entries,nextCursor,hasMore}`。发现额外一条时 hasMore=true；否则 hasMore=null，表示未知，因为 PostgREST 服务端限额可能截断短页。nextCursor 为本页最后一条 ID，空页为 null。调用者可以继续请求直到空页，但不得据此宣称完整数据库快照；并发插入较小 UUID 仍可能漏过游标，RLS 也可能仅暴露部分记录。重复、倒序、游标回退及超量响应均失败。
- `getEntry(id)`：返回经过校验的条目，RLS 可见结果为空时返回 null；不把 null 当作确证全库不存在。
- `createEntry(fields)`：只接受 title/body/sourceType/sourceUrl/publishedAt/topics。复用 validateEntry 与 contentHash；拒绝任何额外字段，包括 owner_id/ownerId/id/revisions/hash。不发送 owner_id、id、时间戳或修订；DB 产生 UID、ID 和默认值。冲突由数据库负责，适配器不承诺本地存储的所有去重语义。

- `updateEntry(id, fields)`：先 `getEntry` 读取当前版本（不存在返回 `not_found`，映射 404）。字段有变化时把当前版本的 camelCase 快照（含 id、hash、importedAt、updatedAt）追加进 `revisions`（超过 1000 条拒绝 `revisions_limit`，映射 409）；无变化则不新增快照。随后以乐观条件 `updated_at=eq.<读取到的值>` 执行 PATCH，并显式写入新 `updated_at`，防止读后写窗口内的并发覆盖。PATCH 返回空行（条件未命中）映射 `conflict` 409；返回行经与 create 相同的 decode 校验，且修订条数必须与写入一致。该方法只是把本地 store 的 update 语义迁移到远端，乐观条件保护的是服务端读后写竞态，客户端仍应刷新后重试 409。

- `listAllEntries()`：循环 `listEntries({limit:100})` 直到 `hasMore` 为 null，返回合并后的全量可见条目数组；仍受 RLS 可见范围与游标语义约束，不承诺数据库全量快照。
- `previewImport(values)`：`values` 为原文字段数组；校验并对照现有条目（正文 hash 或来源 URL）去重，返回 `{total,accepted,duplicates,items:[{index,status,entry}]}`。
- `importEntries(values)`：先预览再批量 POST 去重后的新条目；`{version:1,entries}` 完整导出对象会保留 id、时间戳与修订历史（迁移/恢复路径）。返回 `{imported,duplicates,entries}`。
- `saveAnalysis(analysis)`：把 `{kind:'ai-analysis',model,generatedAt,inputHashes,summary,topics,profile,changes}` 写入 `library_analyses`（`result` 为整个 analysis 对象），并在 `library_analysis_inputs` 记录每个输入条目的 hash；返回分析 id。
- `getAnalysis()`：读取 `library_analyses` 中最新一条（`generated_at` 降序）的 `result`，无结果返回 null。

返回数据仅映射已知 camelCase 字段。原文、来源、日期、主题必须完整符合现有校验且不得被静默清洗；hash 必须与正文一致，ID 必须为 UUID，时间戳必须可解析。snake_case 行的 revisions 按当前本地存储的 camelCase 快照格式验证并保留，忽略未知字段；未支持的历史结构会拒绝，不会假装成功读取。owner_id 和其他 provider 字段不会暴露。

每次请求禁用 redirects，默认 10 秒超时（涵盖响应读取），默认响应上限 4 MiB，最多可配置 16 MiB；检查 Content-Length 并逐块限制实际读取量。过大的合法条目集合也可能失败，调用者应减小页大小。凭据仅出现在 apikey 与 Authorization 请求头。对外错误是 SupabaseAdapterError 的固定 code/status，不包含 token、URL、底层异常或 provider body；不得将请求头写入日志。网络层必须使用遵守 AbortSignal 的 fetch；超时即拒绝调用，但无视 signal 的恶意注入实现仍可能继续其内部操作。创建超时的结果未知，应人工/业务层核实，不能自动重试写入。

运行 `npm test` 验证 mock 合同。真实部署下一步应在隔离环境验证 Auth、owner allowlist/RLS、数据库约束、PostgREST 限额及迁移行为；本次未执行这些验证。
