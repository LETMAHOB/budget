-- =====================================================================
-- 003_feed.sql — лента операций и частые категории (этап 4а)
--
-- 1. v_category_usage — сколько раз категория использовалась за 60 дней
--    (сетка «частых» категорий на экране ввода, раздел 7.2 ТЗ).
-- 2. feed() — лента за месяц с фильтрами (счёт, категория, поиск) одним запросом:
--    операции, итоги по дням и итоги месяца. Фильтр описан один раз,
--    поэтому итоги всегда совпадают со списком (раздел 7.3 ТЗ).
--
-- Запуск: SQL Editor → вставить файл целиком → Run. Повторный запуск безопасен.
-- =====================================================================

begin;

-- ---------------------------------------------------------------------
-- 1. Частота категорий
-- ---------------------------------------------------------------------
create or replace view public.v_category_usage
with (security_invoker = true) as
select c.id                                                    as category_id,
       c.user_id,
       c.kind,
       count(o.id) filter (where o.op_date >= current_date - 60) as uses_60d,
       max(o.op_date)                                          as last_used
  from public.categories c
  left join public.operations o on o.category_id = c.id
 group by c.id, c.user_id, c.kind;

-- ---------------------------------------------------------------------
-- 2. Лента
--   p_month    — любой день нужного месяца
--   p_account  — счёт (операция с него или перевод на него), null — все
--   p_category — категория, null — все
--   p_search   — текст: ищется в категории, счетах и комментарии без учёта регистра
-- Возвращает jsonb:
--   ops     — строки v_ops, новые сверху
--   days    — по дням: расходы ฿, доходы ฿ и ₽
--   summary — за месяц: расходы ฿, доходы ฿ и ₽, число операций
--             (расходы, доходы, переводы; без начальных остатков и корректировок)
-- ---------------------------------------------------------------------
create or replace function public.feed(
  p_month    date,
  p_account  uuid default null,
  p_category uuid default null,
  p_search   text default null
)
returns jsonb
language sql
stable
security invoker
set search_path = ''
as $$
  with f as (
    select o.*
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
    'ops', coalesce((select jsonb_agg(to_jsonb(f) order by f.op_date desc, f.created_at desc) from f), '[]'::jsonb),
    'days', coalesce((
      select jsonb_agg(to_jsonb(d) order by d.op_date desc)
        from (select f.op_date,
                     coalesce(sum(f.amount_thb) filter (where f.kind = 'expense'), 0) as expense_thb,
                     coalesce(sum(f.amount_thb) filter (where f.kind = 'income'), 0)  as income_thb,
                     coalesce(sum(f.amount_rub) filter (where f.kind = 'income'), 0)  as income_rub
                from f
               group by f.op_date) d), '[]'::jsonb),
    'summary', (
      select jsonb_build_object(
               'expense_thb', coalesce(sum(f.amount_thb) filter (where f.kind = 'expense'), 0),
               'income_thb',  coalesce(sum(f.amount_thb) filter (where f.kind = 'income'), 0),
               'income_rub',  coalesce(sum(f.amount_rub) filter (where f.kind = 'income'), 0),
               'ops_count',   count(*) filter (where f.kind in ('expense', 'income', 'transfer')))
        from f)
  )
$$;

-- ---------------------------------------------------------------------
-- Права: только authenticated
-- ---------------------------------------------------------------------
revoke all on public.v_category_usage from anon, public;
grant select on public.v_category_usage to authenticated, service_role;

revoke execute on function public.feed(date, uuid, uuid, text) from anon, public;
grant execute on function public.feed(date, uuid, uuid, text) to authenticated, service_role;

commit;
