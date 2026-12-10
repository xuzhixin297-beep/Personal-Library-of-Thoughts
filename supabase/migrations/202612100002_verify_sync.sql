-- One-time self-test for the GitHub -> Supabase sync workflow. Safe to re-run.
-- Removed once the workflow is verified green.
begin;
select 1 as sync_workflow_selftest;
commit;
