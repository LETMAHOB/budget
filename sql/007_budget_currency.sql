-- =====================================================================
-- 007_budget_currency.sql — бюджет и лимиты в любой валюте (05.12.2026)
--
-- Бюджет месяца и лимиты хранятся в той валюте, в которой их ввели
-- (колонка budgets.currency уже была, раньше всегда писалось THB).
-- Главная и «Все лимиты» показываются в выбранной валюте, по умолчанию —
-- в валюте бюджета текущего месяца.
-- Процент заполнения считается в валюте самого бюджета/лимита: траты
-- переводятся в неё по курсу на дату каждой операции, поэтому процент
-- не скачет вместе с курсом.
--
--   month_overview   — + budget_currency, budget_native; % бюджета в его валюте
--   month_categories — + limit_currency, limit_native; % лимита в его валюте
--   home             — валюта по умолчанию = валюта бюджета; все категории с лимитом
--   set_budget       — + валюта
--
-- Запуск: SQL Editor → вставить файл целиком → Run. Повторный запуск безопасен.
-- =====================================================================

begin;

-- У функций меняются колонки результата или параметры — старые версии удаляем
drop function if exists public.home(text, date);
drop function if exists public.month_categories(date, text, date);
drop function if exists public.set_budget(uuid, numeric, date);

-- ---------------------------------------------------------------------
-- Итоги месяца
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
  v_inc        numeric;
  v_has_prev   boolean;
  v_prev_exp   numeric;
  v_b_amount   numeric;
  v_b_cur      text;
  v_exp_b      numeric;
  v_budget     numeric;
begin
  v_passed := case
    when v_m = date_trunc('month', p_today)::date then extract(day from p_today)::int
    when v_m > p_today then 0
    else v_dim
  end;
  v_ref := least(v_next - 1, p_today);

  select b.amount, b.currency into v_b_amount, v_b_cur
    from public.budgets b
   where b.category_id is null and b.valid_from <= v_m
   order by b.valid_from desc
   limit 1;

  select coalesce(sum(public.fx(o.amount, o.currency, p_currency, o.op_date)) filter (where o.kind = 'expense'), 0),
         coalesce(sum(public.fx(o.amount, o.currency, p_currency, o.op_date)) filter (where o.kind = 'income'), 0),
         coalesce(sum(public.fx(o.amount, o.currency, coalesce(v_b_cur, p_currency), o.op_date)) filter (where o.kind = 'expense'), 0)
    into v_exp, v_inc, v_exp_b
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

  -- бюджет в валюте отображения — по курсу на последний день месяца (текущий месяц — на сегодня)
  v_budget := public.fx(v_b_amount, v_b_cur, p_currency, v_ref);

  return jsonb_build_object(
    'month',           v_m,
    'currency',        p_currency,
    'days_in_month',   v_dim,
    'days_passed',     v_passed,
    'expense',         v_exp,
    'income',          v_inc,
    'budget',          v_budget,
    'budget_left',     v_budget - v_exp,
    'budget_currency', v_b_cur,
    'budget_native',   v_b_amount,
    'budget_pct',      round(100 * v_exp_b / nullif(v_b_amount, 0), 1),
    'has_prev',        v_has_prev,
    'prev_expense',    case when v_has_prev then v_prev_exp end,
    'change_pct',      case when v_has_prev then round(100 * (v_exp / nullif(v_prev_exp, 0) - 1), 1) end
  );
end
$$;

-- ---------------------------------------------------------------------
-- Категории расходов месяца
--   spent, share_pct, limit_amount, limit_left — в валюте отображения
--   limit_native, limit_currency                — лимит как задан
--   limit_pct                                   — в валюте лимита
--   avg3                                        — средние траты за 3 предыдущих месяца
-- ---------------------------------------------------------------------
create or replace function public.month_categories(
  p_month    date,
  p_currency text default 'THB',
  p_today    date default current_date
)
returns table (
  category_id    uuid,
  name           text,
  icon           text,
  spend_type     text,
  sort           int,
  spent          numeric,
  share_pct      numeric,
  limit_amount   numeric,
  limit_native   numeric,
  limit_currency text,
  limit_pct      numeric,
  limit_left     numeric,
  avg3           numeric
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
  lim as (
    select c.id,
           (select b.amount   from public.budgets b, m where b.category_id = c.id and b.valid_from <= m.m order by b.valid_from desc limit 1) as amount,
           (select b.currency from public.budgets b, m where b.category_id = c.id and b.valid_from <= m.m order by b.valid_from desc limit 1) as currency
      from public.categories c
     where c.kind = 'expense'
  ),
  spent as (
    select o.category_id,
           sum(public.fx(o.amount, o.currency, p_currency, o.op_date))                                as s,
           sum(public.fx(o.amount, o.currency, coalesce(l.currency, p_currency), o.op_date))           as s_lim
      from public.v_ops o
      join lim l on l.id = o.category_id
     cross join m
     where o.kind = 'expense' and o.op_date >= m.m and o.op_date < m.next
     group by o.category_id
  ),
  total as (select sum(s) as t from spent),
  avg3 as (
    select o.category_id, round(sum(public.fx(o.amount, o.currency, p_currency, o.op_date)) / 3, 2) as a
      from public.v_ops o, m
     where o.kind = 'expense' and o.op_date >= m.from3 and o.op_date < m.m
     group by o.category_id
  )
  select c.id,
         c.name,
         c.icon,
         c.spend_type,
         c.sort,
         coalesce(sp.s, 0)                                                      as spent,
         round(100 * coalesce(sp.s, 0) / nullif(t.t, 0), 1)                      as share_pct,
         public.fx(l.amount, l.currency, p_currency, m.ref)                      as limit_amount,
         l.amount                                                               as limit_native,
         case when l.amount is not null then l.currency end                     as limit_currency,
         round(100 * coalesce(sp.s_lim, 0) / nullif(l.amount, 0), 1)             as limit_pct,
         public.fx(l.amount, l.currency, p_currency, m.ref) - coalesce(sp.s, 0)  as limit_left,
         coalesce(a.a, 0)                                                       as avg3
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
-- Главная одним запросом.
--   p_currency = null — валюта бюджета текущего месяца (нет бюджета — бат)
--   limits — все категории с лимитом, сначала самые заполненные
-- ---------------------------------------------------------------------
create or replace function public.home(
  p_currency text default null,
  p_today    date default current_date
)
returns jsonb
language plpgsql
stable
security invoker
set search_path = ''
as $$
declare
  v_cur text;
begin
  v_cur := coalesce(
    p_currency,
    (select b.currency from public.budgets b
      where b.category_id is null and b.valid_from <= date_trunc('month', p_today)::date and b.amount is not null
      order by b.valid_from desc limit 1),
    'THB');

  return jsonb_build_object(
    'currency', v_cur,
    'overview', public.month_overview(p_today, v_cur, p_today),
    'limits', coalesce((
      select jsonb_agg(to_jsonb(c) order by c.limit_pct desc nulls last, c.sort)
        from public.month_categories(p_today, v_cur, p_today) c
       where c.limit_native is not null), '[]'::jsonb),
    'today', coalesce((
      select jsonb_agg(to_jsonb(o) || jsonb_build_object('amount_cur', public.fx(o.amount, o.currency, v_cur, o.op_date))
                       order by o.created_at desc)
        from public.v_ops o
       where o.op_date = p_today), '[]'::jsonb)
  );
end
$$;

-- ---------------------------------------------------------------------
-- Задать / изменить / снять бюджет месяца (p_category is null) или лимит категории
-- в валюте p_currency; действует с месяца p_month и дальше.
-- ---------------------------------------------------------------------
create or replace function public.set_budget(
  p_category uuid,
  p_amount   numeric,
  p_month    date,
  p_currency text default 'THB'
)
returns void
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_user uuid := auth.uid();
  v_m    date := date_trunc('month', p_month)::date;
  v_cur  text := upper(trim(coalesce(p_currency, 'THB')));
begin
  if v_user is null then
    raise exception 'Нужно войти в аккаунт';
  end if;
  if p_amount is not null and p_amount <= 0 then
    raise exception 'Сумма должна быть больше нуля';
  end if;
  if v_cur !~ '^[A-Z]{3,5}$' then
    raise exception 'Код валюты — 3–5 латинских букв';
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
    values (v_user, p_category, p_amount, v_cur, v_m)
    on conflict on constraint budgets_one_per_month
    do update set amount = excluded.amount, currency = excluded.currency;
  end if;
end
$$;

-- ---------------------------------------------------------------------
-- Права: только authenticated
-- ---------------------------------------------------------------------
revoke execute on function
  public.month_overview(date, text, date),
  public.month_categories(date, text, date),
  public.home(text, date),
  public.set_budget(uuid, numeric, date, text)
  from anon, public;
grant execute on function
  public.month_overview(date, text, date),
  public.month_categories(date, text, date),
  public.home(text, date),
  public.set_budget(uuid, numeric, date, text)
  to authenticated, service_role;

commit;
