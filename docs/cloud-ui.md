# 最小云端页面

在既有 `LIBRARY_MODE=supabase` 配置下，同一页面显示邮箱/密码登录；本地模式继续使用原有密码与 cookie。只使用已有 Supabase 账号，尚无注册、找回密码或刷新会话功能。配置与 RLS 前提参见 `supabase-http.md`；该旧文档中的 API-only 页面描述已由本页所述闭环取代。

`POST /api/cloud-login` 必须携带应用同源 Origin 和 JSON `{ email, password }`，不接收 endpoint。服务端仅请求配置项目 origin 下固定的 `/auth/v1/token?grant_type=password`，使用 publishable key，禁止重定向。响应流最多 64 KiB，交换 token 与既有 `/auth/v1/user` 验证共享最多 10 秒总截止时间。仅返回 `{ accessToken, expiresIn, user: { id } }`；refresh token、上游用户详情和错误正文不会传给浏览器。按 socket remoteAddress 限制每 15 分钟最多 10 次尝试，不信任转发 IP 头，且与本地认证隔离。反向代理部署下限制会按代理地址聚合。错误信息固定，不输出密码或远端异常内容。

access token 只保存在页面 JS 内存，通过同源 API 的 Bearer 头发送；没有 localStorage、sessionStorage 或 URL token。请求结束即清空密码输入；退出、401 和本地到期计时器清空 token、全部已加载原文、阅读器、编辑器及筛选状态。页面刷新需要重新登录；退出仅终止本页面会话，不撤销 Supabase 上游 token。

云端支持 adapter 游标分页、单篇读取、新建、编辑、导入/导出、主题浏览与重命名、画像与 AI 分析。每页 50 篇，短页的 `hasMore: null` 仍允许继续加载，直到空页。页面提示搜索、筛选和日期排序仅基于已加载原文，不声明全库完整性；主题、画像与导入去重基于 `listAllEntries` 拉取的全库可见快照，仍受 RLS 可见范围约束。文本渲染使用 textContent / DOM API，不使用 innerHTML。

验证：`npm test`、`node --check public/app.js`。新增 mock HTTP 测试覆盖登录最小返回值与独立身份验证、密码错误、Origin、固定 endpoint、remoteAddress 限流、响应字段与错误脱敏、重定向、64 KiB 流边界、网络失败及超时。未连接真实 Supabase，未使用真实账号。真实 RLS、账号策略与浏览器交互/无障碍仍需集成验收；mock 通过不证明云端 owner 或写入权限。
