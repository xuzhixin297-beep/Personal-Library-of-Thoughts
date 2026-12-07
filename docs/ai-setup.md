# AI 密钥配置指南（详细版）

## 一句话结论

密钥放在项目根目录下一个叫 **`.env`** 的文件里（注意开头有个点），**永远不会进 GitHub**。GitHub 上放的是[模板 `../.env.example`](../.env.example)，里面只有变量名、没有真密钥。

## 第 1 步：确认手上有密钥

到 [DeepSeek 开放平台](https://platform.deepseek.com) →「API Keys」→「创建 API Key」→ 复制一串形如 `sk-xxxxxxxx` 的字符串。

⚠️ **这串密钥就是密码本身**：不要贴进聊天、不要发截图、不要写进任何会提交到 GitHub 的文件。

## 第 2 步：在项目里创建 `.env` 文件（Windows）

任选一种方法：

**方法 A（最简单，用记事本）：**
1. 打开项目文件夹 `E:\Personal Library of Thoughts Project`。
2. 新建一个文本文档，命名为 `.env`（连点一起）。
   - 如果 Windows 提示「必须输入文件名」，就用「另存为」→ 文件名填 `.env`，保存类型选「所有文件」。
3. 把下面这段贴进去，替换掉 `sk-在这里粘贴你的密钥`：

```ini
OWNER_PASSWORD=请改成你自己的长密码
SESSION_SECRET=请改成一段足够长的随机字符串
AI_ENDPOINT=https://api.deepseek.com/v1
AI_API_KEY=sk-在这里粘贴你的密钥
AI_MODEL=deepseek-chat
```

**方法 B（用 PowerShell，一行搞定）：**

```powershell
Copy-Item .env.example .env
```
然后打开生成的 `.env`，把 `AI_API_KEY` 那一行改成你的真实密钥，`OWNER_PASSWORD` 和 `SESSION_SECRET` 也换成你自己的。

## 第 3 步：本地运行时带上它

密钥写进 `.env` 后，程序**不会自动读它**，启动时要加 `--env-file`：

```powershell
node --env-file=.env server.mjs
```

启动后浏览器打开 `http://127.0.0.1:3000`（端口以启动日志为准），进入「思想画像」，看到「AI 分析」按钮可用，就说明密钥配置成功。

## 第 4 步：部署到隐藏子域时，密钥放哪

部署到 Render / Railway 等托管平台时，`.env` 文件不会跟着部署（也不该跟着）。密钥要填进托管平台的「环境变量 / Environment Variables」面板：

| 变量名 | 值 |
| --- | --- |
| `OWNER_PASSWORD` | 你自己的长密码（本地模式） |
| `SESSION_SECRET` | 一段长随机串 |
| `AI_ENDPOINT` | `https://api.deepseek.com/v1` |
| `AI_API_KEY` | 你的真实密钥 |
| `AI_MODEL` | `deepseek-chat` |

（云端 Supabase 模式另有 `LIBRARY_MODE`、`SUPABASE_URL`、`SUPABASE_PUBLISHABLE_KEY`，见[部署指南](deploy-hidden-subdomain.md)。）

## 密钥到底用在哪、会不会泄露

- **用在哪**：只在你进入「思想画像」并**主动点击授权 AI 分析**后，服务器才会拿它去问 DeepSeek。
- **会不会泄露**：密钥只在**服务器端**使用，浏览器永远看不到它；页面上没有任何地方会把它回传给前端。
- **三条铁律**：不进聊天、不进 GitHub、不进任何截图。

## 常见问题

- **为什么必须是 `deepseek-chat`？** 程序的 AI 分析要求模型以固定 JSON 格式返回，`deepseek-chat`（V3）支持，`deepseek-reasoner`（R1）不支持。
- **忘了加 `--env-file` 会怎样？** 不会报错，只是「思想画像」里的 AI 分析显示「未配置」；补上参数重启即可。
- **`.env` 会被 Git 提交吗？** 不会。`.gitignore` 已经忽略了 `.env`、`.env.*`（只保留了 `.env.example` 模板）。
