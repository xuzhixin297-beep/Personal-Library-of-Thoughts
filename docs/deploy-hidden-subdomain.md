# 部署到隐藏子域（详细版）

## 先明确一件事：部署需要一个「托管账号」

把图书馆放到一个只有你知道的网址（隐藏子域），本质是把它跑在一台公共服务器上。这一步**必须由你本人注册一个托管平台账号**（我无法替你注册，也不该拿到你的账号密码）。下面的指南把「你该点哪几步」写清楚了，你建好账号后告诉我，我可以继续带你走完剩下的配置。

## 两条路线，先看结论

| | 路线 A：云端模式（推荐） | 路线 B：本地模式 + 持久磁盘 |
| --- | --- | --- |
| 托管 | Render（免费）+ Supabase（免费） | Railway / Fly / 一台 VPS |
| 数据放哪 | Supabase 数据库（持久、私密） | 挂载的磁盘卷（持久） |
| 22 篇是否已就位 | 需先「云端导入」（**此功能我尚未补齐**） | ✅ 已就位 |
| AI 画像 | 需先补「云端 AI」（**尚未补齐**） | ✅ 可用 |
| 费用 | 免费额度基本够 | Railway/Fly 需少量费用或绑卡 |
| 复杂度 | 多几步（两个服务） | 少几步 |

**为什么推荐路线 A**：免费、数据持久（不随重启丢失）、私密（数据库行级权限 + 邮箱登录）。缺点是云端目前还缺「导入」和「AI 分析」两个功能——**你选这条，我下一步就先把这两个功能补齐**，让 22 篇和 AI 都能在线上用。

**路线 B 的取舍**：你现在 22 篇已经在本地数据里，AI/导入/备份也都能用；但需要一个带「持久磁盘」的主机，免费方案基本都不带持久磁盘，通常要少量付费或绑卡。

## 路线 A 具体步骤（Render + Supabase）

> 完整步骤较长，你注册好 Render 和 Supabase 两个账号后，我再带你逐步走。骨架如下：

1. **建 Supabase 项目**（免费）→ 拿到 `SUPABASE_URL` 和 `SUPABASE_PUBLISHABLE_KEY`。
2. **执行建表 SQL**：打开 Supabase SQL Editor，粘贴并运行 `supabase/migrations/202612070001_private_library.sql`（已含 RLS 行级权限，保证只有你自己能读写）。
3. **建一个你自己的登录账号**：Supabase → Authentication → Add user → 填邮箱 + 密码。
4. **建 Render 服务**：Render → New → Web Service → 连接这个 GitHub 仓库 → 用已有的 `Dockerfile` 部署。
5. **填环境变量**（Render 的 Environment 面板）：

| 变量 | 值 |
| --- | --- |
| `LIBRARY_MODE` | `supabase` |
| `SUPABASE_URL` | 第 1 步拿到的 URL |
| `SUPABASE_PUBLISHABLE_KEY` | 第 1 步拿到的 key |
| `AI_ENDPOINT` | `https://api.deepseek.com/v1` |
| `AI_API_KEY` | 你的 DeepSeek 密钥 |
| `AI_MODEL` | `deepseek-chat` |

6. **设隐藏子域**：Render 会给一个随机子域（如 `https://frogs-3x.onrender.com`），这个随机地址本身就是「隐藏」的；把它记下来，不要外传。默认服务挂在 `/library/` 路径下；想让它在根路径就把 `BASE_PATH` 设为 `/`。

## 路线 B 具体步骤（Railway 挂卷 + 本地模式）

1. 注册 Railway → New Project → Deploy from GitHub → 选本仓库。
2. 添加一个 **Volume**，挂载到 `/app/data`（这样 `data/library.json` 不会随重启丢失）。
3. 环境变量只填 `OWNER_PASSWORD`、`SESSION_SECRET`、`AI_*`（和 `.env` 里一样，密钥填在平台面板、不进仓库）。
4. Railway 给一个子域，记下来不外传。

## 现在需要你做的

告诉我你选 **A（Render + Supabase）** 还是 **B（Railway 挂卷）**，并且**去对应的平台注册一个账号**（两个都是网页点几下、用 GitHub 账号就能登录）。注册好之后告诉我，我就继续：路线 A 我会先补齐「云端导入 + 云端 AI」再带你部署；路线 B 我可以直接把挂卷和环境变量列到每一步。
