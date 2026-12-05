-- =====================================================================
-- 002_accounts.sql — экран «Счета» и «Новый счёт» (этап 3)
--
-- 1. Коды валют: 3–5 латинских букв (было ровно 3) — чтобы можно было завести счёт в USDT
--    и ввести «другую» валюту вроде USDC.
-- 2. v_balances: добавлены колонки группы счёта (group_key, group_name, group_sort).
-- 3. v_balance_groups: итоги по группам, доля группы, общий итог в ₽/฿/$/¥.
-- 4. create_account(): счёт и начальный остаток (operation 'opening') одной транзакцией.
--
-- Запуск: SQL Editor → вставить файл целиком → Run. Повторный запуск безопасен.
-- =====================================================================

begin;

-- ---------------------------------------------------------------------
-- 1. Коды валют 3–5 букв
-- ---------------------------------------------------------------------
alter table public.accounts   drop constraint if exists accounts_currency_check;
alter table public.accounts   add  constraint accounts_currency_check   check (currency ~ '^[A-Z]{3,5}$');

alter table public.operations drop constraint if exists operations_currency_check;
alter table public.operations add  constraint operations_currency_check check (currency ~ '^[A-Z]{3,5}$');

alter table public.budgets    drop constraint if exists budgets_currency_check;
alter table public.budgets    add  constraint budgets_currency_check    check (currency ~ '^[A-Z]{3,5}$');

alter table public.rates      drop constraint if exists rates_currency_check;
alter table public.rates      add  constraint rates_currency_check      check (currency ~ '^[A-Z]{3,5}$' and currency <> 'RUB');

-- ---------------------------------------------------------------------
-- 2. Группа счёта (раздел 7.4 ТЗ): наличные и накопления — отдельные группы,
--    остальные счета — по валюте. Правило живёт здесь, а не в приложении.
--    Новые колонки добавлены в конец: create or replace view это разрешает.
-- ---------------------------------------------------------------------
create or replace view public.v_balances
with (security_invoker = true) as
select a.id                    as account_id,
       a.user_id,
       a.name,
       a.currency,
       a.kind,
       a.sort,
       a.archived_at,
       coalesce(l.balance, 0)  as balance,
       public.fx(coalesce(l.balance, 0), a.currency, 'RUB', current_date) as balance_rub,
       public.fx(coalesce(l.balance, 0), a.currency, 'THB', current_date) as balance_thb,
       public.fx(coalesce(l.balance, 0), a.currency, 'USD', current_date) as balance_usd,
       public.fx(coalesce(l.balance, 0), a.currency, 'CNY', current_date) as balance_cny,
       case a.kind
         when 'cash'    then 'cash'
         when 'savings' then 'savings'
         else 'cur:' || a.currency
       end                     as group_key,
       case
         when a.kind = 'cash'    then 'Наличные'
         when a.kind = 'savings' then 'Накопления'
         else case a.currency
                when 'THB'  then 'Баты'
                when 'CNY'  then 'Юани'
                when 'USD'  then 'Доллары'
                when 'RUB'  then 'Рубли'
                when 'EUR'  then 'Евро'
                when 'KZT'  then 'Тенге'
                when 'USDT' then 'USDT'
                else a.currency
              end
       end                     as group_name,
       case
         when a.kind = 'cash'    then 10
         when a.kind = 'savings' then 100
         else case a.currency
                when 'THB'  then 20
                when 'CNY'  then 30
                when 'USD'  then 40
                when 'RUB'  then 50
                when 'EUR'  then 60
                when 'KZT'  then 70
                when 'USDT' then 80
                else 90
              end
       end                     as group_sort
  from public.accounts a
  left join (select account_id, sum(amount) as balance
               from public.v_legs
              group by account_id) l on l.account_id = a.id;

-- ---------------------------------------------------------------------
-- 3. Итоги по группам для экрана «Счета» (архивные счета не входят).
--    balance — итог в валюте группы, если в группе одна валюта (иначе null).
--    share_pct — доля группы во всех деньгах (считается через рубли).
--    total_* — всего на счетах, одинаково в каждой строке пользователя.
-- ---------------------------------------------------------------------
create or replace view public.v_balance_groups
with (security_invoker = true) as
select b.user_id,
       b.group_key,
       b.group_name,
       b.group_sort,
       count(*)                                                        as accounts,
       case when count(distinct b.currency) = 1 then min(b.currency) end as currency,
       case when count(distinct b.currency) = 1 then sum(b.balance)  end as balance,
       sum(b.balance_rub)                                              as balance_rub,
       sum(b.balance_thb)                                              as balance_thb,
       sum(b.balance_usd)                                              as balance_usd,
       sum(b.balance_cny)                                              as balance_cny,
       round(100 * sum(b.balance_rub)
             / nullif(sum(sum(b.balance_rub)) over (partition by b.user_id), 0), 1) as share_pct,
       sum(sum(b.balance_rub)) over (partition by b.user_id)           as total_rub,
       sum(sum(b.balance_thb)) over (partition by b.user_id)           as total_thb,
       sum(sum(b.balance_usd)) over (partition by b.user_id)           as total_usd,
       sum(sum(b.balance_cny)) over (partition by b.user_id)           as total_cny
  from public.v_balances b
 where b.archived_at is null
 group by b.user_id, b.group_key, b.group_name, b.group_sort;

-- ---------------------------------------------------------------------
-- 4. Новый счёт + начальный остаток одной транзакцией (раздел 7.7 ТЗ).
--    Если одна из двух вставок не прошла — не сохраняется ничего.
--    p_date — дата телефона (у сервера своя дата в UTC).
--    Счёт встаёт в конец списка: sort = максимальный + 10.
-- ---------------------------------------------------------------------
create or replace function public.create_account(
  p_name    text,
  p_currency text,
  p_kind    text,
  p_opening numeric,
  p_date    date
)
returns uuid
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_user uuid := auth.uid();
  v_id   uuid;
begin
  if v_user is null then
    raise exception 'Нужно войти в аккаунт';
  end if;

  insert into public.accounts (user_id, name, currency, kind, sort)
  values (v_user,
          trim(p_name),
          upper(trim(p_currency)),
          p_kind,
          coalesce((select max(a.sort) from public.accounts a where a.user_id = v_user), 0) + 10)
  returning id into v_id;

  insert into public.operations (id, user_id, op_date, kind, account_id, amount, currency)
  values (gen_random_uuid(), v_user, coalesce(p_date, current_date), 'opening', v_id,
          coalesce(p_opening, 0), upper(trim(p_currency)));

  return v_id;
end
$$;

-- ---------------------------------------------------------------------
-- Права: как в 001 — только authenticated
-- ---------------------------------------------------------------------
revoke all on public.v_balances, public.v_balance_groups from anon, public;
grant select on public.v_balances, public.v_balance_groups to authenticated, service_role;

revoke execute on function public.create_account(text, text, text, numeric, date) from anon, public;
grant execute on function public.create_account(text, text, text, numeric, date) to authenticated, service_role;

commit;
