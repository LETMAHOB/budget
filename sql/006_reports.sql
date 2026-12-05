-- =====================================================================
-- 006_reports.sql — главная, лимиты, отчёты и лента в выбранной валюте (этап 5)
--
-- Правило пересчёта (решение 05.12.2026, вариант A): каждая операция переводится
-- в валюту отображения по курсу на дату самой операции — public.fx(…, op_date).
-- Поэтому прошлые месяцы не «плывут» вместе с сегодняшним курсом.
-- Бюджет и лимиты хранятся в батах; в другой валюте показываются по курсу
-- на последний день месяца (для текущего месяца — на сегодня).
-- Проценты бюджета и лимитов считаются в батах — в валюте, в которой они заданы.
--
-- p_today — дата телефона (у сервера своя дата в UTC): от неё зависят «прошло дней»
-- и сравнение «к той же дате прошлого месяца».
--
--   feed(...)             — лента: + p_currency, суммы в выбранной валюте (*_cur)
--   month_overview(...)   — итоги месяца: расходы, доходы, бюджет, сравнение с прошлым
--   month_categories(...) — категории расходов месяца: потрачено, доля, лимит, в среднем за 3 мес.
--   report(...)           — отчёты: нарастающий итог по дням, типы расходов, доходы за 6 месяцев
--   home(...)             — главная одним запросом: итоги, «Требуют внимания», операции сегодня
--   set_budget(...)       — задать / изменить / снять бюджет месяца или лимит категории
--
-- Запуск: SQL Editor → вставить файл целиком → Run. Повторный запуск безопасен.
-- =====================================================================

begin;

-- ---------------------------------------------------------------------
-- 1. Лента с валютой. У функции новый параметр — старую версию удаляем,
--    иначе в базе останутся две функции feed с разными параметрами.
-- ---------------------------------------------------------------------
drop function if exists public.feed(date, uuid, uuid, text);

create or replace function public.feed(
  p_month    date,
  p_account  uuid default null,
  p_category uuid default null,
  p_search   text default null,
  p_currency text default 'RUB'
)
returns jsonb
language sql
stable
security invoker
set search_path = ''
as $$
  with f as (
    select o.*, public.fx(o.amount, o.currency, p_currency, o.op_date) as amount_cur
      from public.v_ops o
     where o.op_date >= date_trunc('month', p_month)::date
       and o.op_date <  (date_trunc('month', p_month) + interval '1 month')::date
       and (p_account is null or o.account_id = p_account or o.to_account_id = p_account)
       and (p_category is null or o.category_id = p_category)
       and (coalesce(trim(p_search), '') = ''
            or concat_ws(' ', o.category_name, o.account_name, o.to_account_name, o.comment)
               ilike '%' || replace(replace(replace(trim(p_search), '\', '\\'), '%', '\%'), '_', '\_') || '%')
  )
  select jsonb_build_object(
    'currency', p_currency,
    'ops', coalesce((select jsonb_agg(to_jsonb(f) order by f.op_date desc, f.created_at desc) from f), '[]'::jsonb),
    'days', coalesce((
      select jsonb_agg(to_jsonb(d) order by d.op_date desc)
        from (select f.op_date,
                     coalesce(sum(f.amount_cur) filter (where f.kind = 'expense'), 0) as expense_cur,
                     coalesce(sum(f.amount_cur) filter (where f.kind = 'income'), 0)  as income_cur
                from f
               group by f.op_date) d), '[]'::jsonb),
    'summary', (
      select jsonb_build_object(
               'expense_cur', coalesce(sum(f.amount_cur) filter (where f.kind = 'expense'), 0),
               'income_cur',  coalesce(sum(f.amount_cur) filter (where f.kind = 'income'), 0),
               'ops_count',   count(*) filter (where f.kind in ('expense', 'income', 'transfer')))
        from f)
  )
$$;

-- ---------------------------------------------------------------------
-- 2. Итоги месяца
-- ---------------------------------------------------------------------
create or replace function public.month_overview(
  p_month    date,
  p_currency text default 'THB',
  p_today    date default current_date
)
returns jsonb
language plpgsql
stable
security invoker
set search_path = ''
as $$
declare
  v_m          date := date_trunc('month', p_month)::date;
  v_next       date := (date_trunc('month', p_month) + interval '1 month')::date;
  v_prev       date := (date_trunc('month', p_month) - interval '1 month')::date;
  v_dim        int  := extract(day from (date_trunc('month', p_month) + interval '1 month - 1 day'))::int;
  v_passed     int;
  v_ref        date;
  v_exp        numeric;
  v_exp_thb    numeric;
  v_inc        numeric;
  v_has_prev   boolean;
  v_prev_exp   numeric;
  v_b_amount   numeric;
  v_b_cur      text;
  v_budget     numeric;
  v_budget_thb numeric;
begin
  v_passed := case
    when v_m = date_trunc('month', p_today)::date then extract(day from p_today)::int
    when v_m > p_today then 0
    else v_dim
  end;
  v_ref := least(v_next - 1, p_today);

  select coalesce(sum(public.fx(o.amount, o.currency, p_currency, o.op_date)) filter (where o.kind = 'expense'), 0),
         coalesce(sum(o.amount_thb) filter (where o.kind = 'expense'), 0),
         coalesce(sum(public.fx(o.amount, o.currency, p_currency, o.op_date)) filter (where o.kind = 'income'), 0)
    into v_exp, v_exp_thb, v_inc
    from public.v_ops o
   where o.op_date >= v_m and o.op_date < v_next;

  select exists (select 1 from public.operations o where o.op_date >= v_prev and o.op_date < v_m)
    into v_has_prev;

  -- прошлый месяц: текущий — до того же числа, прошедший — целиком
  select coalesce(sum(public.fx(o.amount, o.currency, p_currency, o.op_date)), 0)
    into v_prev_exp
    from public.v_ops o
   where o.kind = 'expense'
     and o.op_date >= v_prev and o.op_date < v_m
     and (v_passed = v_dim or extract(day from o.op_date) <= v_passed);

  select b.amount, b.currency into v_b_amount, v_b_cur
    from public.budgets b
   where b.category_id is null and b.valid_from <= v_m
   order by b.valid_from desc
   limit 1;
  v_budget_thb := public.fx(v_b_amount, v_b_cur, 'THB', v_ref);
  v_budget     := public.fx(v_b_amount, v_b_cur, p_currency, v_ref);

  return jsonb_build_object(
    'month',         v_m,
    'currency',      p_currency,
    'days_in_month', v_dim,
    'days_passed',   v_passed,
    'expense',       v_exp,
    'income',        v_inc,
    'budget',        v_budget,
    'budget_left',   v_budget - v_exp,
    'budget_pct',    round(100 * v_exp_thb / nullif(v_budget_thb, 0), 1),
    'has_prev',      v_has_prev,
    'prev_expense',  case when v_has_prev then v_prev_exp end,
    'change_pct',    case when v_has_prev then round(100 * (v_exp / nullif(v_prev_exp, 0) - 1), 1) end
  );
end
$$;

-- ---------------------------------------------------------------------
-- 3. Категории расходов месяца (все неархивные + архивные, если по ним были траты)
--    spent / share_pct — в валюте отображения; limit_pct — в батах (как задан лимит);
--    avg3 — средние траты за 3 предыдущих месяца (подсказка при задании лимита).
-- ---------------------------------------------------------------------
create or replace function public.month_categories(
  p_month    date,
  p_currency text default 'THB',
  p_today    date default current_date
)
returns table (
  category_id   uuid,
  name          text,
  icon          text,
  spend_type    text,
  sort          int,
  spent         numeric,
  share_pct     numeric,
  limit_amount  numeric,
  limit_thb     numeric,
  limit_pct     numeric,
  limit_left    numeric,
  avg3          numeric
)
language sql
stable
security invoker
set search_path = ''
as $$
  with m as (
    select date_trunc('month', p_month)::date                              as m,
           (date_trunc('month', p_month) + interval '1 month')::date       as next,
           (date_trunc('month', p_month) - interval '3 month')::date       as from3,
           least((date_trunc('month', p_month) + interval '1 month - 1 day')::date, p_today) as ref
  ),
  spent as (
    select o.category_id,
           sum(public.fx(o.amount, o.currency, p_currency, o.op_date)) as s,
           sum(o.amount_thb)                                            as s_thb
      from public.v_ops o, m
     where o.kind = 'expense' and o.op_date >= m.m and o.op_date < m.next
     group by o.category_id
  ),
  total as (select sum(s) as t from spent),
  avg3 as (
    select o.category_id, round(sum(public.fx(o.amount, o.currency, p_currency, o.op_date)) / 3, 2) as a
      from public.v_ops o, m
     where o.kind = 'expense' and o.op_date >= m.from3 and o.op_date < m.m
     group by o.category_id
  ),
  lim as (
    select c.id,
           (select b.amount   from public.budgets b, m where b.category_id = c.id and b.valid_from <= m.m order by b.valid_from desc limit 1) as amount,
           (select b.currency from public.budgets b, m where b.category_id = c.id and b.valid_from <= m.m order by b.valid_from desc limit 1) as currency
      from public.categories c
     where c.kind = 'expense'
  )
  select c.id,
         c.name,
         c.icon,
         c.spend_type,
         c.sort,
         coalesce(sp.s, 0)                                                     as spent,
         round(100 * coalesce(sp.s, 0) / nullif(t.t, 0), 1)                     as share_pct,
         public.fx(l.amount, l.currency, p_currency, m.ref)                     as limit_amount,
         public.fx(l.amount, l.currency, 'THB', m.ref)                          as limit_thb,
         round(100 * coalesce(sp.s_thb, 0) / nullif(public.fx(l.amount, l.currency, 'THB', m.ref), 0), 1) as limit_pct,
         public.fx(l.amount, l.currency, p_currency, m.ref) - coalesce(sp.s, 0) as limit_left,
         coalesce(a.a, 0)                                                      as avg3
    from public.categories c
    cross join m
    cross join total t
    left join spent sp on sp.category_id = c.id
    left join avg3  a  on a.category_id  = c.id
    left join lim   l  on l.id           = c.id
   where c.kind = 'expense'
     and (c.archived_at is null or sp.s is not null)
   order by coalesce(sp.s, 0) desc, c.sort
$$;

-- ---------------------------------------------------------------------
-- 4. Отчёты месяца одним запросом
--   daily   — по дням: нарастающий итог расходов (будущие дни текущего месяца — null)
--             и нарастающий итог прошлого месяца (если в нём были операции)
--   types   — расходы по типам: сумма и доля
--   incomes — доходы за 6 месяцев, последний — выбранный
-- ---------------------------------------------------------------------
create or replace function public.report(
  p_month    date,
  p_currency text default 'RUB',
  p_today    date default current_date
)
returns jsonb
language plpgsql
stable
security invoker
set search_path = ''
as $$
declare
  v_m        date := date_trunc('month', p_month)::date;
  v_next     date := (date_trunc('month', p_month) + interval '1 month')::date;
  v_prev     date := (date_trunc('month', p_month) - interval '1 month')::date;
  v_prev_dim int  := extract(day from (date_trunc('month', p_month) - interval '1 day'))::int;
  v_overview jsonb;
  v_daily    jsonb;
  v_types    jsonb;
  v_incomes  jsonb;
begin
  v_overview := public.month_overview(p_month, p_currency, p_today);

  with cur as (
    select extract(day from o.op_date)::int as day, sum(public.fx(o.amount, o.currency, p_currency, o.op_date)) as s
      from public.v_ops o
     where o.kind = 'expense' and o.op_date >= v_m and o.op_date < v_next
     group by 1
  ),
  prv as (
    select extract(day from o.op_date)::int as day, sum(public.fx(o.amount, o.currency, p_currency, o.op_date)) as s
      from public.v_ops o
     where o.kind = 'expense' and o.op_date >= v_prev and o.op_date < v_m
     group by 1
  )
  select jsonb_agg(jsonb_build_object(
           'day',  d.day,
           'cum',  case when d.day > (v_overview->>'days_passed')::int then null
                        else (select coalesce(sum(cur.s), 0) from cur where cur.day <= d.day) end,
           'prev', case when not (v_overview->>'has_prev')::boolean or d.day > v_prev_dim then null
                        else (select coalesce(sum(prv.s), 0) from prv where prv.day <= d.day) end
         ) order by d.day)
    into v_daily
    from generate_series(1, (v_overview->>'days_in_month')::int) as d(day);

  with t as (
    select o.spend_type, sum(public.fx(o.amount, o.currency, p_currency, o.op_date)) as s
      from public.v_ops o
     where o.kind = 'expense' and o.op_date >= v_m and o.op_date < v_next
     group by o.spend_type
  )
  select coalesce(jsonb_agg(jsonb_build_object(
           'spend_type', t.spend_type,
           'amount',     t.s,
           'pct',        round(100 * t.s / nullif((select sum(t2.s) from t t2), 0), 1)
         ) order by array_position(array['mandatory', 'extra', 'fun', 'optional'], t.spend_type)), '[]'::jsonb)
    into v_types
    from t;

  select jsonb_agg(jsonb_build_object(
           'month',  mm.month,
           'amount', (select coalesce(sum(public.fx(o.amount, o.currency, p_currency, o.op_date)), 0)
                        from public.v_ops o
                       where o.kind = 'income'
                         and o.op_date >= mm.month
                         and o.op_date < (mm.month + interval '1 month')::date)
         ) order by mm.month)
    into v_incomes
    from (select (v_m - make_interval(months => k))::date as month from generate_series(0, 5) as k) mm;

  return jsonb_build_object('overview', v_overview, 'daily', v_daily, 'types', v_types, 'incomes', v_incomes);
end
$$;

-- ---------------------------------------------------------------------
-- 5. Главная одним запросом (валюта по умолчанию — бат: в ней задан бюджет)
--   attention — категории, где потрачено ≥ 80% лимита
--   today     — операции за сегодня (новые сверху)
-- ---------------------------------------------------------------------
create or replace function public.home(
  p_currency text default 'THB',
  p_today    date default current_date
)
returns jsonb
language sql
stable
security invoker
set search_path = ''
as $$
  select jsonb_build_object(
    'overview',  public.month_overview(p_today, p_currency, p_today),
    'attention', coalesce((
      select jsonb_agg(to_jsonb(c) order by c.limit_pct desc)
        from public.month_categories(p_today, p_currency, p_today) c
       where c.limit_pct >= 80), '[]'::jsonb),
    'today', coalesce((
      select jsonb_agg(to_jsonb(o) || jsonb_build_object('amount_cur', public.fx(o.amount, o.currency, p_currency, o.op_date))
                       order by o.created_at desc)
        from public.v_ops o
       where o.op_date = p_today), '[]'::jsonb)
  )
$$;

-- ---------------------------------------------------------------------
-- 6. Задать / изменить / снять бюджет месяца (p_category is null) или лимит категории.
--    Действует с месяца p_month и дальше; прошлые месяцы не переписываются (7.8 ТЗ).
--    p_amount is null — снять. Если раньше лимита не было — строка этого месяца просто удаляется.
-- ---------------------------------------------------------------------
create or replace function public.set_budget(
  p_category uuid,
  p_amount   numeric,
  p_month    date
)
returns void
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_user uuid := auth.uid();
  v_m    date := date_trunc('month', p_month)::date;
begin
  if v_user is null then
    raise exception 'Нужно войти в аккаунт';
  end if;
  if p_amount is not null and p_amount <= 0 then
    raise exception 'Сумма должна быть больше нуля';
  end if;
  if p_category is not null
     and not exists (select 1 from public.categories c
                      where c.id = p_category and c.user_id = v_user and c.kind = 'expense') then
    raise exception 'Категория расходов не найдена';
  end if;

  if p_amount is null and not exists (
       select 1 from public.budgets b
        where b.user_id = v_user and b.category_id is not distinct from p_category and b.valid_from < v_m) then
    delete from public.budgets b
     where b.user_id = v_user and b.category_id is not distinct from p_category and b.valid_from = v_m;
  else
    insert into public.budgets (user_id, category_id, amount, currency, valid_from)
    values (v_user, p_category, p_amount, 'THB', v_m)
    on conflict on constraint budgets_one_per_month
    do update set amount = excluded.amount, currency = excluded.currency;
  end if;
end
$$;

-- ---------------------------------------------------------------------
-- Права: только authenticated
-- ---------------------------------------------------------------------
revoke execute on function
  public.feed(date, uuid, uuid, text, text),
  public.month_overview(date, text, date),
  public.month_categories(date, text, date),
  public.report(date, text, date),
  public.home(text, date),
  public.set_budget(uuid, numeric, date)
  from anon, public;
grant execute on function
  public.feed(date, uuid, uuid, text, text),
  public.month_overview(date, text, date),
  public.month_categories(date, text, date),
  public.report(date, text, date),
  public.home(text, date),
  public.set_budget(uuid, numeric, date)
  to authenticated, service_role;

commit;
