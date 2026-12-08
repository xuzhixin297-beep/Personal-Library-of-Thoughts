# Render 部署手册（云端模式）

把本图书馆部署到 [Render](https://render.com) 免费额度，数据存 Supabase，AI 分析走 DeepSeek。上线后得到一个只有你知道的隐藏网址，不接主站导航。

## 0. 一键蓝图（推荐）
仓库里已放好 `render.yaml`，绝大多数配置都替你填好了（Supabase 地址/key、AI 地址/模型、HOST、BASE_PATH）。三步：

1. render.com 用 GitHub 登录 → **New** → **Blueprint**。
2. 连接 `xuzhixin297-beep/Personal-Library-of-Thoughts`，Render 自动读取 `render.yaml` 生成服务。
3. 唯一要手动填的是 **`AI_API_KEY`**（部署页会提示，把本地 `.env` 里的 `AI_API_KEY` 贴进去）。其余点 **Apply** / **Create**。

等状态变 **Live**，跳到下面第 4 节做迁移。若想完全手动配置，继续看第 1–3 节。

## 前置
Supabase 三步已完成：**建表 → 创建 Auth 账号 → 把 UID 写入 `private.library_owner_allowlist`**。

## 1. Render 建服务
1. 打开 render.com，用 GitHub 账号注册/登录。
2. 右上 **New** → **Web Service**。
3. 连接仓库 `xuzhixin297-beep/Personal-Library-of-Thoughts`（未授权时先连 GitHub）。
4. 填写：
   - **Name**：随意，如 `personal-library`。
   - **Region**：选离你近的（如 Singapore）。
   - **Branch**：`main`。
   - **Runtime**：Node。
   - **Build Command**：留空（应用零依赖，无需 `npm install`）。
   - **Start Command**：`node server.mjs`。
5. **Advanced** 里把 **Node Version** 设为 `22`。

## 2. 环境变量
在 **Environment** 区逐个 **Add Environment Variable**：

| 变量 | 值 |
| --- | --- |
| `LIBRARY_MODE` | `supabase` |
| `SUPABASE_URL` | `https://semhucbyrqvtljmqfyxd.supabase.co` |
| `SUPABASE_PUBLISHABLE_KEY` | `sb_publishable_3vwq3MqylGke5M8BuyZ0Pw_O0ZcZBem` |
| `AI_ENDPOINT` | 从本地 `.env` 复制 `AI_ENDPOINT` |
| `AI_API_KEY` | 从本地 `.env` 复制 `AI_API_KEY` |
| `AI_MODEL` | `deepseek-chat` |
| `HOST` | `0.0.0.0` |
| `BASE_PATH` | `/library` |

> `NODE_ENV` 与 `PORT` 由 Render 自动注入，不用填。`HOST=0.0.0.0` 必须填，否则应用只监听本机回环、Render 无法转发。
> AI 三个值务必与本地 `.env` 完全一致（本地已经用它成功跑通过）。

## 3. 部署
点 **Create Web Service**，等 build + deploy（约 1–2 分钟，状态变 **Live**）。

你的隐藏网址 = `https://<服务名>.onrender.com/library/`（不接主站、不对外宣传，只有知道这串才能访问）。

## 4. 迁移 22 篇 + 跑 AI 画像
本地执行（把 `<服务名>`/`<EMAIL>`/`<PASSWORD>` 换成实际值，EMAIL/PASSWORD 是 Supabase 第 2 步设的登录账号）：

```
node scripts/migrate-to-cloud.mjs https://<服务名>.onrender.com/library <EMAIL> <PASSWORD>
```

看到 `导入结果 200 {"imported":22,…}` 即成功。然后登录网页 → 「思想画像」页点「重新分析」，跑出云端 AI 画像。

## 验证清单
- 邮箱 + 密码能登录。
- 时间线 / 主题 / 画像显示 22 篇。
- 新建、修订、导入导出、主题改名、AI 分析都可用。
- 未登录 / 未授权的请求一律被挡（401/403）。
