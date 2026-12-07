-- TEST DATABASE ONLY. Run as postgres after the migration with ON_ERROR_STOP.
-- Actual role/JWT simulations and exception-based assertions; no pgTAP required.
-- Never execute this fixture script against a production project.
begin;

create function pg_temp.assert_true(ok boolean, label text) returns void
language plpgsql as $$ begin
  if ok is distinct from true then raise exception 'ASSERT FAILED: %', label; end if;
end $$;
create function pg_temp.expect_denied(statement text, expected_state text, label text) returns void
language plpgsql as $$
declare observed text;
begin
  begin
    execute statement;
  exception when others then
    get stacked diagnostics observed = returned_sqlstate;
    if observed = expected_state then return; end if;
    raise exception 'ASSERT FAILED: %, expected %, received %', label, expected_state, observed;
  end;
  raise exception 'ASSERT FAILED: % unexpectedly succeeded', label;
end $$;
-- Grant only the transaction-local test assertion helpers, not production helpers.
-- pg_temp is a lookup alias, not the actual catalog schema name for GRANT.
do $$ begin
  execute format('grant usage on schema %I to anon, authenticated', pg_my_temp_schema()::regnamespace::text);
end $$;
grant execute on function pg_temp.assert_true(boolean,text) to anon, authenticated;
grant execute on function pg_temp.expect_denied(text,text,text) to anon, authenticated;

-- Fixture IDs have no credentials, email or login; rollback removes them.
insert into auth.users(id) values
 ('aaaaaaaa-0000-4000-8000-000000000001'),
 ('bbbbbbbb-0000-4000-8000-000000000002');
-- Tests temporarily replace the singleton only in this rollback transaction.
delete from private.library_owner_allowlist;
insert into private.library_owner_allowlist(owner_id) values ('aaaaaaaa-0000-4000-8000-000000000001');
insert into public.library_entries(id,owner_id,title,body,content_hash) values
 ('eeeeeeee-0000-4000-8000-000000000002','bbbbbbbb-0000-4000-8000-000000000002','B secret','B secret',repeat('b',64));
insert into public.library_analyses(id,owner_id,model,result) values
 ('cccccccc-0000-4000-8000-000000000002','bbbbbbbb-0000-4000-8000-000000000002','test','{}');
insert into public.library_capture_evidence(owner_id,entry_id,account_id,evidence_ref,observation) values
 ('bbbbbbbb-0000-4000-8000-000000000002','eeeeeeee-0000-4000-8000-000000000002','B','test/b.png','{}');
insert into public.library_analysis_inputs(owner_id,analysis_id,entry_id,input_hash) values
 ('bbbbbbbb-0000-4000-8000-000000000002','cccccccc-0000-4000-8000-000000000002','eeeeeeee-0000-4000-8000-000000000002',repeat('b',64));

set local role anon;
select set_config('request.jwt.claims','{"role":"anon"}',true);
do $$ declare t text; begin
  foreach t in array array['library_entries','library_capture_evidence','library_analyses','library_analysis_inputs'] loop
    perform pg_temp.expect_denied(format('select * from public.%I',t),'42501','anon read ' || t);
    perform pg_temp.expect_denied(format('delete from public.%I',t),'42501','anon delete ' || t);
    perform pg_temp.expect_denied(format('update public.%I set owner_id = owner_id',t),'42501','anon update ' || t);
  end loop;
end $$;
select pg_temp.expect_denied($q$insert into public.library_entries(title,body,content_hash) values ('x','x',repeat('a',64))$q$,'42501','anon entry insert');
select pg_temp.expect_denied($q$insert into public.library_analyses(model,result) values ('test','{}')$q$,'42501','anon analysis insert');
select pg_temp.expect_denied($q$insert into public.library_capture_evidence(account_id,evidence_ref,observation) values ('x','test/x.png','{}')$q$,'42501','anon evidence insert');
select pg_temp.expect_denied($q$insert into public.library_analysis_inputs(analysis_id,entry_id,input_hash) values ('cccccccc-0000-4000-8000-000000000002','eeeeeeee-0000-4000-8000-000000000002',repeat('b',64))$q$,'42501','anon input insert');
reset role;
set local role authenticated;
select set_config('request.jwt.claims','{"sub":"aaaaaaaa-0000-4000-8000-000000000001","role":"authenticated"}',true);
select pg_temp.assert_true(private.is_library_owner(), 'A allowlisted');
select pg_temp.expect_denied($q$insert into private.library_owner_allowlist(owner_id) values ('aaaaaaaa-0000-4000-8000-000000000001')$q$,'42501','A cannot configure allowlist');
insert into public.library_entries(id,title,body,content_hash) values
 ('eeeeeeee-0000-4000-8000-000000000001','A','A original',repeat('a',64));
insert into public.library_analyses(id,model,result) values
 ('cccccccc-0000-4000-8000-000000000001','test','{}');
insert into public.library_capture_evidence(entry_id,account_id,evidence_ref,observation) values
 ('eeeeeeee-0000-4000-8000-000000000001','A','test/a.png','{}');
insert into public.library_analysis_inputs(analysis_id,entry_id,input_hash) values
 ('cccccccc-0000-4000-8000-000000000001','eeeeeeee-0000-4000-8000-000000000001',repeat('a',64));
do $$ declare t text; n integer; begin
 foreach t in array array['library_entries','library_capture_evidence','library_analyses','library_analysis_inputs'] loop
   execute format('select count(*) from public.%I',t) into n;
   perform pg_temp.assert_true(n = 1, 'A sees exactly own row ' || t);
   execute format('update public.%I set owner_id = owner_id',t);
   get diagnostics n = row_count;
   perform pg_temp.assert_true(n = 1, 'A updates exactly own row ' || t);
   perform pg_temp.expect_denied(format('update public.%I set owner_id = %L',t,'bbbbbbbb-0000-4000-8000-000000000002'),'42501','owner transfer denied ' || t);
 end loop;
end $$;
select pg_temp.expect_denied($q$insert into public.library_entries(owner_id,title,body,content_hash) values ('bbbbbbbb-0000-4000-8000-000000000002','x','x',repeat('a',64))$q$,'42501','A insert as B');
-- Valid A owner_id but foreign B references must fail composite foreign keys.
select pg_temp.expect_denied($q$insert into public.library_capture_evidence(entry_id,account_id,evidence_ref,observation) values ('eeeeeeee-0000-4000-8000-000000000002','A','test/x.png','{}')$q$,'23503','capture foreign entry insert');
select pg_temp.expect_denied($q$update public.library_capture_evidence set entry_id='eeeeeeee-0000-4000-8000-000000000002'$q$,'23503','capture foreign entry update');
select pg_temp.expect_denied($q$insert into public.library_analysis_inputs(analysis_id,entry_id,input_hash) values ('cccccccc-0000-4000-8000-000000000001','eeeeeeee-0000-4000-8000-000000000002',repeat('a',64))$q$,'23503','analysis foreign entry insert');
select pg_temp.expect_denied($q$insert into public.library_analysis_inputs(analysis_id,entry_id,input_hash) values ('cccccccc-0000-4000-8000-000000000002','eeeeeeee-0000-4000-8000-000000000001',repeat('a',64))$q$,'23503','foreign analysis insert');
select pg_temp.expect_denied($q$update public.library_analysis_inputs set analysis_id='cccccccc-0000-4000-8000-000000000002'$q$,'23503','foreign analysis update');
select pg_temp.expect_denied($q$update public.library_analysis_inputs set entry_id='eeeeeeee-0000-4000-8000-000000000002'$q$,'23503','analysis foreign entry update');

select set_config('request.jwt.claims','{"sub":"bbbbbbbb-0000-4000-8000-000000000002","role":"authenticated"}',true);
select pg_temp.assert_true(not private.is_library_owner(), 'B not allowlisted');
select pg_temp.expect_denied($q$insert into private.library_owner_allowlist(owner_id) values ('bbbbbbbb-0000-4000-8000-000000000002')$q$,'42501','B cannot self-register');
select pg_temp.expect_denied($q$update private.library_owner_allowlist set owner_id='bbbbbbbb-0000-4000-8000-000000000002'$q$,'42501','B cannot replace owner');
do $$ declare t text; n integer; begin
 foreach t in array array['library_entries','library_capture_evidence','library_analyses','library_analysis_inputs'] loop
   execute format('select count(*) from public.%I',t) into n;
   perform pg_temp.assert_true(n = 0, 'B cannot read even B-owned fixture ' || t);
   execute format('update public.%I set owner_id = owner_id',t);
   get diagnostics n = row_count;
   perform pg_temp.assert_true(n = 0, 'B update touches zero rows ' || t);
   execute format('delete from public.%I',t);
   get diagnostics n = row_count;
   perform pg_temp.assert_true(n = 0, 'B delete touches zero rows ' || t);
 end loop;
end $$;
select pg_temp.expect_denied($q$insert into public.library_entries(title,body,content_hash) values ('x','x',repeat('b',64))$q$,'42501','B own entry insert denied');
select pg_temp.expect_denied($q$insert into public.library_entries(owner_id,title,body,content_hash) values ('aaaaaaaa-0000-4000-8000-000000000001','x','x',repeat('b',64))$q$,'42501','B spoof A insert denied');
select pg_temp.expect_denied($q$insert into public.library_analyses(model,result) values ('test','{}')$q$,'42501','B analysis insert denied');
select pg_temp.expect_denied($q$insert into public.library_capture_evidence(account_id,evidence_ref,observation) values ('B','test/b.png','{}')$q$,'42501','B evidence insert denied');
select pg_temp.expect_denied($q$insert into public.library_analysis_inputs(analysis_id,entry_id,input_hash) values ('cccccccc-0000-4000-8000-000000000002','eeeeeeee-0000-4000-8000-000000000002',repeat('b',64))$q$,'42501','B input insert denied');

select set_config('request.jwt.claims','{"sub":"aaaaaaaa-0000-4000-8000-000000000001","role":"authenticated"}',true);
-- Positive DELETE assertions, in dependency order.
do $$ declare t text; n integer; begin
 foreach t in array array['library_analysis_inputs','library_capture_evidence','library_analyses','library_entries'] loop
   execute format('delete from public.%I',t);
   get diagnostics n = row_count;
   perform pg_temp.assert_true(n = 1, 'A deletes exactly own row ' || t);
 end loop;
end $$;
reset role;
select pg_temp.assert_true((select bool_and(relrowsecurity and relforcerowsecurity) from pg_class where oid in (
 'private.library_owner_allowlist'::regclass,'public.library_entries'::regclass,
 'public.library_capture_evidence'::regclass,'public.library_analyses'::regclass,
 'public.library_analysis_inputs'::regclass)), 'all tables enable and force RLS');
rollback;
-- A successful run reaches ROLLBACK with no ASSERT FAILED / ERROR.
