# Supabase 私人资料库迁移草案

**状态：可审查草案，未上线，未连接数据库，未迁移 JSON，未接入现有 API 或前端。隔离 PostgreSQL 16 CI 权限测试已通过（提交88968a0），尚未在真实 Supabase 项目验收。** 当前程序仍使用 `lib/store.mjs` 的 Node JSON 文件；执行本草案也不会自动切换应用的数据源。

## 最小操作

1. 先审查 `supabase/migrations/202612070001_private_library.sql`。在 Supabase 后台确认目标项目，备份后以管理员身份在 SQL Editor 执行完整 migration。它创建新对象，不删除现有 JSON；不是可反复执行的幂等脚本。优先在独立测试项目演练。
2. 在该项目 Authentication 后台创建或确认自己的 Auth 用户，复制 **Auth User UUID**。在自己的 SQL Editor 私密执行下面语句，将占位 UUID 替换为自己的实际 UUID。无需向任何人发送 UUID，也不要发送密码、API key、service-role key 或数据库连接凭据。

   ```sql
   insert into private.library_owner_allowlist (owner_id)
   values ('你的实际 Auth User UUID'::uuid);
   ```

3. 保持 `private` schema 不在 API exposed schemas 内。只有 `public` 业务表供未来经过 Auth 登录的客户端使用。当前应用尚不使用这些表，因此这一步不等于应用已具备 Supabase 登录或云存储功能。

白名单是单行表，只允许管理员配置；所有 `authenticated` 用户都不能直接读写它，更不能自注册为所有者。没有白名单时所有普通客户端业务请求都被拒绝。要更换所有者，管理员必须有意识地处理已有数据归属和备份；仅替换白名单会令旧 owner 的数据对新 owner 不可见，不自动转移资料。

## 数据映射与边界

- `library_entries`：原文、来源、日期、人工主题、SHA-256 hash、导入/更新时间及 `revisions` JSON 数组。修订保留现有完整快照形式，不另建空泛版本表。导入时将空日期转换为 SQL `NULL`，字段由 camelCase 映射为 snake_case。
- `library_capture_evidence`：证据相对路径、采集账号、观察 JSON、人工作证确认 JSON、可选已确认条目关联。保留现有观察中的日期精度、展开/截断状态、作者核验、页面/会话信息时由后续适配层填写 observation。这里只保存元数据，没有建立 Storage bucket，没有上传截图或公开下载地址；本地路径不会在云端自动可用。
- `library_analyses`：分析模型、生成时间、结果 JSON；`library_analysis_inputs` 保存多篇输入的 entry ID 与当时 hash。两条复合外键同时绑定 owner 与分析/原文，阻止跨 owner 引用。分析输入与原文有关联时禁止删除原文，避免丢失来源；先明确删除相关分析/输入及采集关联后再删除原文。删除分析自动删除其输入映射。

所有五张表都启用并强制 RLS，业务表同时设置普通及 restrictive owner policy：必须 `auth.uid()` 在管理员白名单且 `owner_id = auth.uid()`，读取与写入分别经 USING / WITH CHECK。撤销 PUBLIC、anon 权限，仅授予 authenticated 必要 SELECT/INSERT/UPDATE/DELETE。私有 SECURITY DEFINER 函数只返回当前 UID 是否在白名单，固定空 search_path、不接受用户 UUID、不授予 anon 执行权限；它由 migration 的 postgres 管理员拥有。不要改成普通用户拥有，也不要将数据库管理员或 service-role 凭据放入浏览器。管理员/BYPASSRLS 本来就能越过 RLS；本测试不把管理员当不可信客户端。

最小草案没有新增触发器、用户注册逻辑、会话表或队列表。`updated_at`、修订追加、规范化 hash、重复判定（Moments 包含日期、其他类型按正文或来源 URL）、主题项验证、来源 URL 验证、采集人工确认及 AI 引文校验仍需未来服务层继续调用现有模块。数据库提供字段基本约束和引用隔离，并不声称完整复制 Node 的语义校验。分析 result/revisions/observation 的 JSON 中不能被当作可直接查询的外键；应只从当前 owner 可见原文构造内容，analysis_inputs 是输入关系的权威来源。未来接入必须校验 JSON 中的引文 entryId 与关系一致，不能凭任意 JSON ID 绕过 RLS读取原文。

## 只在隔离测试库运行权限测试

`supabase/tests/private_library.sql` 是可执行 PostgreSQL 测试，使用事务、临时断言函数、SET LOCAL ROLE 和 JWT claims 模拟真实权限；任一断言不成立就抛出异常，正常结束执行 ROLLBACK。它包含管理员临时 fixture、anon、白名单 owner A、非白名单 B（连 B 自己名下预置行也不可访问）、白名单自注册拒绝、正向 CRUD、owner 转移拒绝、跨 owner 采集/分析引用插入与更新拒绝以及 RLS 元数据断言。

**只在新建且业务表为空的测试库执行。不要在生产项目执行该测试文件。** 脚本在事务内临时清空白名单并创建两个测试 Auth UUID；预期 rollback 不持久化，但测试期间可能发生锁定，失败后连接必须明确回滚。已有数据也会使“恰有一行”的断言失败。它需要以 postgres/具有 SET ROLE 与 Auth fixture 写入权限的管理员连接执行。

如测试机装有 `psql`，对测试库执行（由你在本机安全配置连接，不要把凭据提交到仓库或发给助手）：

```sh
psql "$TEST_DATABASE_URL" -X -v ON_ERROR_STOP=1 -f supabase/migrations/202612070001_private_library.sql
psql "$TEST_DATABASE_URL" -X -v ON_ERROR_STOP=1 -f supabase/tests/private_library.sql
```

`TEST_DATABASE_URL` 必须指向专用测试库。也可在测试项目 SQL Editor 按次序执行两个完整文件；出现错误立即 `ROLLBACK;`，不要把错误视为通过。成功证据应包含无 ERROR/ASSERT FAILED、最终 ROLLBACK，以及所测 migration 版本。当前仅做了本机工具可用性只读检查：PATH 未找到 `psql` 或 `docker`；本机未执行这些 SQL。随后通过 [CI 47800813824](https://github.com/xuzhixin297-beep/Personal-Library-of-Thoughts/actions/runs/47800813824) 在隔离 PostgreSQL 16 中成功执行 bootstrap、migration 与权限测试（提交88968a0，运行结论Success）。bootstrap仅模拟auth.users/auth.uid与anon/authenticated角色，不等于真实Supabase环境验收。

## 后续接入仍需独立工作

需要实现 Supabase Auth 登录、服务端鉴权及数据适配、带备份/核对的 JSON 导入、前端状态处理、证据私有存储及真实测试库验收。不能用管理员密钥替代每请求用户鉴权。部署、线上迁移、已有数据导入和切换数据源均不在本次草案交付范围。
