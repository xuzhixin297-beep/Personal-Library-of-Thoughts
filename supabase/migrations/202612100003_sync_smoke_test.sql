-- 临时冒烟测试：验证 GitHub → Supabase 自动同步链路（本文件稍后删除）。
-- 仅执行一条无副作用语句，证明 CI 能连上数据库并成功应用迁移。
select 1 as sync_smoke_ok;
