# 主站集成与隐私边界（决策）

> 目标：把「思想藏书室」以**私密**方式接入主站，不在导航栏出现，不进入公开构建产物。本文是已核实的集成决策，不是未验证的部署模板。

## 已核实事实

| 项 | 值 |
|---|---|
| 主站地址 | https://anteimudane.com（裸域 301 → https://www.anteimudane.com/） |
| 主站仓库 | https://github.com/xuzhixin297-beep/xuzhixin297-beep.github.io |
| 主站形态 | Astro 静态构建 → GitHub Pages（仓库 HEAD `27e230cfe12a254ff7a0372c5c6bfbd1f1445d14`） |
| 主站 Supabase | 已含客户端 `src/lib/supabase.js`；只证明接入，不证明 RLS 安全或拥有后台管理权 |
| `/library/` | 当前 404，主站未接入 |

主站是纯静态 Pages，**没有 Node 运行时**，不能直接运行现有 `server.mjs`。因此「同域同进程」这条在本地模式默认假设的路，在主站上不成立，必须二选一（见下）。

## 集成决策

**推荐：把藏书室部署为独立 Node 服务，放在隐藏 URL（独立子域或主站反向代理路径），主站零改动、不增加任何导航入口。**

理由：现有云端模式（`LIBRARY_MODE=supabase`）已经是一个完整的认证 + 数据服务，访问控制由 Supabase RLS 兜底。把它部署到有 Node 能力的主机后，主站不需要改代码——藏书室是一个「别人不知道网址、知道也登不进来」的独立服务。这符合「不对外人可见」的原始约束，也避免把私有数据或服务逻辑塞进公开的静态仓库。

两条可选落地路径：

- **路径 A（推荐，主站零改动）**：把云端模式部署到 Render / Railway / Fly.io / VPS，绑定独立隐藏子域（如 `library.anteimudane.com`）。主站仓库与 Pages 产物完全不接触藏书室代码或数据。
- **路径 B（同域反向代理）**：若用户拥有主站网关/DNS 控制权，用 HTTPS 网关把 `/library/` 转发到独立 Node 源站（保留现有实现）。见 [部署边界](deployment.md) 的 nginx 模板。裸域与 www 是不同 origin，`APP_ORIGIN` 必须与实际访问 origin 完全一致。

**不采用**：把现有前端静态化后直接塞进 Astro 站点。那需要把「浏览器直连 Supabase」重写一遍（现有云端前端走 `server.mjs` 代理，见 `public/app.js` 的 `api()` 相对路径 `./api/*`），还要在主站公开仓库里暴露可发布密钥、配置和业务壳。当前无此必要，风险大于收益。

## 隐私边界（已实现，可验证）

真正的访问控制不是「隐藏 URL」，而是下面每一层都必须成立：

1. **认证**：本地模式单所有者口令；云端模式 Supabase 邮箱密码，服务端用同一 Bearer 令牌经 `/auth/v1/user` 验证身份后才代理数据请求。登录有频率限制。
2. **数据访问 = RLS**：云端所有 `entries` 读写都经过数据库行级安全策略与 owner allowlist；服务端不信任客户端传来的任何身份字段。RLS 隔离测试已通过（PostgreSQL 16），真实项目 RLS 部署仍待验收。
3. **不进入公开产物**：私有原文、分析结果、令牌绝不进入主站 Astro 构建产物、翻译缓存或任何公开仓库提交。
4. **HTTP 防护**：匿名读 `entries/export/profile/analysis` 返回 401；跨站写请求（`Origin` 不符）返回 403；错误只回固定安全信息，不回传 Supabase 响应体或凭据。
5. **响应头**：`no-store`、`noindex`、CSP；本地模式登录 cookie 为 `HttpOnly` + `SameSite=Strict` +（生产）`Secure`。
6. **静态服务白名单**：只允许显式白名单的静态资源；数据文件绝不通过静态目录提供。

代码/测试落点：本地鉴权与同源在 `lib/auth.mjs` + `test/backend.test.mjs`；云端令牌验证与错误脱敏在 `lib/supabase-auth.mjs` + `test/supabase-auth.test.mjs`、`test/supabase-http.test.mjs`；RLS 隔离在 `supabase/migrations/` + `supabase/tests/private_library.sql`。

## 上线验收清单（需用户托管/域操作后执行）

- [ ] 匿名读取 `entries` / `export` / `profile` / `analysis` 均 401。
- [ ] 跨站（不同 `Origin`）写请求 403。
- [ ] 生产 cookie 为 `HttpOnly`、`SameSite=Strict`、`Secure`；退出后旧会话失效。
- [ ] 云端 owner 能新建、阅读、编辑并看到修订历史；非 owner 账号即使能登录也看不到/写不进数据（RLS 生效）。
- [ ] 真实数据与密钥未出现在主站静态文件、Pages 构建日志或公开仓库中。
- [ ] 主站导航栏无任何藏书室入口；`/library/` 之外的公共页面不含私有内容。

## 当前缺口

- 尚未在任何托管上部署或打通公网 HTTPS 网关（需要用户提供托管账号与域名 DNS 控制权）。
- 真实 Supabase 项目的 RLS / owner allowlist 尚未部署验收（目前只有隔离数据库测试）。
- 微信原文与 AI 画像仍需用户提供材料与凭据，见 README「尚待完成」。
