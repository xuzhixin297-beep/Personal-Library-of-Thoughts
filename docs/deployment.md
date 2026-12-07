# 私密部署准备

目标主站：https://anteimudane.com
主站仓库：https://github.com/xuzhixin297-beep/xuzhixin297-beep.github.io

本文件中的配置是部署模板，不代表服务已上线。主站已核实为 Astro 静态构建部署到 GitHub Pages（仓库HEAD 27e230cfe12a254ff7a0372c5c6bfbd1f1445d14）。线上裸域301到 https://www.anteimudane.com/ ，/library/ 当前404。最终路由需结合实际托管账号落实。

主站没有Node运行时，不能直接运行现有server.mjs。现有Supabase客户端只证明已接入项目，不能证明RLS安全或拥有后台管理权。可选路线：静态/library外壳配认证与严格RLS后端（需改造现有存储/API）；或新增HTTPS网关按/library路径转发到独立Node源站（保留现有实现）。后者需要网关、源站与DNS控制权，模板不会自动创建这些资源。私密数据不可进入主站构建产物或翻译缓存。实际APP_ORIGIN必须与最终访问origin一致，裸域与www不是同一origin。

证据：[主站工作流](https://github.com/xuzhixin297-beep/xuzhixin297-beep.github.io/blob/27e230cfe12a254ff7a0372c5c6bfbd1f1445d14/.github/workflows/deploy.yml)、[Astro配置](https://github.com/xuzhixin297-beep/xuzhixin297-beep.github.io/blob/27e230cfe12a254ff7a0372c5c6bfbd1f1445d14/astro.config.mjs)、[Supabase客户端](https://github.com/xuzhixin297-beep/xuzhixin297-beep.github.io/blob/27e230cfe12a254ff7a0372c5c6bfbd1f1445d14/src/lib/supabase.js)。

## Node 服务

可直接运行 Node.js 22，或使用根目录 Dockerfile 构建。容器使用 node 非 root 用户；宿主挂载目录必须允许容器 node 用户写入。真实数据位于 DATA_FILE 指向的文件，分析结果保存在同一目录 analysis.json。不要多实例共用该 JSON 文件。

必须在运行环境设置 OWNER_PASSWORD、SESSION_SECRET、NODE_ENV=production、APP_ORIGIN=https://anteimudane.com。若采用独立子域，APP_ORIGIN 改成该子域 origin。不要把凭据写入镜像、公开 compose 或提交记录。

容器模板只提供 Node 服务，不包含 TLS 终止；生产环境需可信 HTTPS 反向代理。默认监听容器 0.0.0.0:3000，BASE_PATH=/library，DATA_FILE=/app/data/library.json。容器仅发布到宿主 loopback 或私有网络，由代理访问。

## 同域代理模板

仅在能控制主站入口代理时适用，不能直接粘贴到 GitHub Pages 设置中。

```nginx
location /library/ {
    proxy_pass http://127.0.0.1:3000;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-Proto https;
    client_max_body_size 5m;
    proxy_read_timeout 45s;
}
location = /library {
    return 308 /library/;
}
```

服务通过 APP_ORIGIN 校验写请求，不信任客户端传入的 X-Forwarded-* 来确定来源。不要缓存 /library/ 或其 API。主站不增加导航入口。

## 上线验收

匿名直接读取 entries/export/profile/analysis 必须401；跨站写请求必须403；登录cookie必须HttpOnly、SameSite=Strict与Secure；退出后旧会话失效。验证录入、刷新持久化、备份导出与空库恢复。检查数据和密钥没有出现在公开静态文件或仓库中。

目前容器构建与公网HTTPS尚未运行验证。本地Node测试不替代部署验收。
