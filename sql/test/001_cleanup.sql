-- =====================================================================
-- Удаление тестовых данных из 001_test_data.sql.
-- Стартовые категории остаются — они настоящие.
-- После запуска итоговый запрос должен показать нули во всех колонках.
-- =====================================================================

do $$
declare
  u      uuid := (select id from auth.users order by created_at limit 1);
  a_cash uuid := 'aaaaaaaa-0000-4000-8000-000000000001';
  a_cny  uuid := 'aaaaaaaa-0000-4000-8000-000000000002';
  a_rub  uuid := 'aaaaaaaa-0000-4000-8000-000000000003';
begin
  delete from public.operations
   where account_id in (a_cash, a_cny, a_rub) or to_account_id in (a_cash, a_cny, a_rub);
  delete from public.budgets  where user_id = u and valid_from in ('2026-09-01', '2026-10-01');
  delete from public.accounts where id in (a_cash, a_cny, a_rub);
  delete from public.rates    where rate_date in ('2026-09-01', '2026-10-01');
end
$$;

select (select count(*) from public.operations) as operations,
       (select count(*) from public.accounts)   as accounts,
       (select count(*) from public.budgets)    as budgets,
       (select count(*) from public.rates)      as rates;
