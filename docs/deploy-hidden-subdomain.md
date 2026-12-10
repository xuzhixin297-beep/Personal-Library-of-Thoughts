# 部署到隐藏子域（详细版）

## 先明确一件事：部署需要一个「托管账号」

把图书馆放到一个只有你知道的网址（隐藏子域），本质是把它跑在一台公共服务器上。这一步**必须由你本人注册一个托管平台账号**（我无法替你注册，也不该拿到你的账号密码）。下面的指南把「你该点哪几步」写清楚了，你建好账号后告诉我，我可以继续带你走完剩下的配置。

## 两条路线，先看结论

| | 路线 A：云端模式（推荐） | 路线 B：本地模式 + 持久磁盘 |
| --- | --- | --- |
| 托管 | Render（免费）+ Supabase（免费） | Railway / Fly / 一台 VPS |
| 数据放哪 | Supabase 数据库（持久、私密） | 挂载的磁盘卷（持久） |
| 22 篇是否已就位 | ✅ 云端导入已就绪（上线后一键导入） | ✅ 已就位 |
| AI 画像 | ✅ 云端 AI 分析已就绪 | ✅ 可用 |
| 费用 | 免费额度基本够 | Railway/Fly 需少量费用或绑卡 |
| 复杂度 | 多几步（两个服务） | 少几步 |

**为什么推荐路线 A**：免费、数据持久（不随重启丢失）、私密（数据库行级权限 + 邮箱登录）。「云端导入」和「云端 AI 分析」我**已经补齐**——上线后即可把 22 篇原文一键导入并跑出画像。

**路线 B 的取舍**：云端模式现在已经完整（导入 + AI 都能用），路线 B 不再有优势，反而需要带「持久磁盘」的付费主机。**建议直接走路线 A。**

## 路线 A 具体步骤（Render + Supabase）

> 完整步骤较长，你注册好 Render 和 Supabase 两个账号后，我再带你逐步走。骨架如下：

1. **建 Supabase 项目**（免费）→ 拿到 `SUPABASE_URL` 和 `SUPABASE_PUBLISHABLE_KEY`。
2. **执行建表 SQL**：`supabase/migrations/` 里的 SQL 已由 [Sync Supabase SQL](.github/workflows/supabase-migrate.yml) 在推送到 `main` 时自动执行到 Supabase（需先在仓库 Settings → Secrets 配置 `SUPABASE_DB_URL`，取 Session pooler URI）；若想手动，也可打开 Supabase SQL Editor，按文件名顺序粘贴运行这些 SQL（已含 RLS 行级权限，保证只有你自己能读写）。
3. **建一个你自己的登录账号**：Supabase → Authentication → Add user → 填邮箱 + 密码；复制这个用户的 **Auth User UUID**（形如 `aaaa-bbbb-...`）。
4. **把自己设为「图书馆所有者」**（最关键的一步，不执行则无人有权读写数据）：回到 SQL Editor，执行下面这句，把 UUID 换成你自己的：
   ```sql
   insert into private.library_owner_allowlist (owner_id)
   values ('你的实际 Auth User UUID'::uuid);
   ```
5. **建 Render 服务**：Render → New → Web Service → 连接这个 GitHub 仓库 → 用已有的 `Dockerfile` 部署。
6. **填环境变量**（Render 的 Environment 面板）：

| 变量 | 值 |
| --- | --- |
| `LIBRARY_MODE` | `supabase` |
| `SUPABASE_URL` | 第 1 步拿到的 URL |
| `SUPABASE_PUBLISHABLE_KEY` | 第 1 步拿到的 key |
| `AI_ENDPOINT` | `https://api.deepseek.com/v1` |
| `AI_API_KEY` | 你的 DeepSeek 密钥 |
| `AI_MODEL` | `deepseek-chat` |

7. **设隐藏子域**：Render 会给一个随机子域（如 `https://frogs-3x.onrender.com`），这个随机地址本身就是「隐藏」的；把它记下来，不要外传。默认服务挂在 `/library/` 路径下；想让它在根路径就把 `BASE_PATH` 设为 `/`。登录时用的是第 3 步设置的 Supabase 邮箱 + 密码（云端模式不需要本地 `OWNER_PASSWORD` / `SESSION_SECRET`）。

## 路线 B 具体步骤（Railway 挂卷 + 本地模式 · 已不推荐）

1. 注册 Railway → New Project → Deploy from GitHub → 选本仓库。
2. 添加一个 **Volume**，挂载到 `/app/data`（这样 `data/library.json` 不会随重启丢失）。
3. 环境变量只填 `OWNER_PASSWORD`、`SESSION_SECRET`、`AI_*`（和 `.env` 里一样，密钥填在平台面板、不进仓库）。
4. Railway 给一个子域，记下来不外传。

## 现在需要你做的

你已经有 Supabase 账号了，所以只剩一件事：**去 [render.com](https://render.com) 用 GitHub 账号免费注册**（网页点几下即可，我不需要你的账号密码）。

然后把这两个值发给我（只发值、别发密码）：
1. Supabase 项目的 **Project URL**（形如 `https://xxxx.supabase.co`）
2. Supabase 的 **anon/publishable key**（以 `sb_publishable_` 开头）

拿到后我就带你走完上面的路线 A：建表 → 建登录账号 → 把你设为所有者 → 部署 → 一键导入 22 篇 → 跑 AI 画像。
