-- =====================================================================
-- 008_settings.sql — этап 6: Настройки и экспорт (разделы 7.9, 8 ТЗ)
--
--   save_category  — создать или изменить категорию (название, иконка, тип расходов);
--                    проверка дублей названий, порядок новой категории — в конце её типа
--   move_account   — сдвинуть счёт вверх/вниз внутри его группы на экране «Счета»
--   export_csv     — все операции одним CSV-текстом (для Excel / Power BI)
--
-- Новых таблиц нет — RLS не меняется. Архив и возврат из архива категорий и счетов —
-- обычное обновление поля archived_at (защиту служебных категорий держит триггер categories_protect).
--
-- Запуск: SQL Editor → вставить файл целиком → Run. Повторный запуск безопасен.
-- =====================================================================

begin;

-- ---------------------------------------------------------------------
-- Категория: p_id = null — новая, иначе изменить существующую.
-- Вид (расход/доход) у существующей не меняется. Тип расходов — только у расходных;
-- смена типа переразмечает всю историю категории (раздел 8 ТЗ).
-- ---------------------------------------------------------------------
create or replace function public.save_category(
  p_id         uuid,
  p_kind       text,
  p_name       text,
  p_spend_type text,
  p_icon       text
)
returns uuid
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_user  uuid := auth.uid();
  v_name  text := btrim(coalesce(p_name, ''));
  v_kind  text;
  v_type  text;
  v_id    uuid;
  v_dup   timestamptz;
begin
  if v_name = '' then
    raise exception 'Введите название категории';
  end if;
  if length(v_name) > 40 then
    raise exception 'Название длиннее 40 символов';
  end if;

  if p_id is null then
    v_kind := p_kind;
  else
    select c.kind into v_kind from public.categories c where c.id = p_id;
    if not found then
      raise exception 'Категория не найдена';
    end if;
  end if;

  if v_kind not in ('expense', 'income') then
    raise exception 'Вид категории — расход или доход';
  end if;

  v_type := case when v_kind = 'expense' then p_spend_type end;
  if v_kind = 'expense' and (v_type is null or v_type not in ('mandatory', 'extra', 'fun', 'optional')) then
    raise exception 'Выберите тип расходов';
  end if;

  -- Дубль названия в том же виде (без учёта регистра)
  select c.archived_at into v_dup
    from public.categories c
   where c.user_id = v_user
     and c.kind = v_kind
     and lower(c.name) = lower(v_name)
     and c.id is distinct from p_id
   order by c.archived_at nulls first
   limit 1;
  if found then
    if v_dup is null then
      raise exception 'Категория «%» уже есть', v_name;
    else
      raise exception 'Категория «%» есть в архиве — верните её оттуда', v_name;
    end if;
  end if;

  if p_id is null then
    insert into public.categories (user_id, name, kind, spend_type, icon, sort)
    values (
      v_user, v_name, v_kind, v_type, coalesce(nullif(p_icon, ''), 'dots'),
      -- в конец своего типа расходов (или вида для доходов)
      coalesce(
        (select max(c.sort) from public.categories c
          where c.user_id = v_user and c.kind = v_kind and c.spend_type is not distinct from v_type),
        (select max(c.sort) from public.categories c where c.user_id = v_user),
        0) + 1
    )
    returning id into v_id;
    return v_id;
  end if;

  update public.categories c
     set name = v_name,
         spend_type = v_type,
         icon = coalesce(nullif(p_icon, ''), c.icon)
   where c.id = p_id;
  return p_id;
end
$$;

-- ---------------------------------------------------------------------
-- Порядок счетов: p_dir = -1 — выше, 1 — ниже. Меняется местами с соседом
-- в той же группе (группы — v_balances, как на экране «Счета»). Архивные не участвуют.
-- Сначала порядок нормализуется (10, 20, 30…), чтобы одинаковые sort не мешали обмену.
-- ---------------------------------------------------------------------
create or replace function public.move_account(p_account uuid, p_dir int)
returns void
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_group      text;
  v_sort       int;
  v_other      uuid;
  v_other_sort int;
begin
  if p_dir not in (-1, 1) then
    raise exception 'Направление — -1 или 1';
  end if;

  with r as (
    select a.id, (row_number() over (order by a.sort, a.name, a.id) * 10)::int as s
      from public.accounts a
     where a.user_id = auth.uid()
  )
  update public.accounts a set sort = r.s from r where a.id = r.id and a.sort <> r.s;

  select b.group_key, b.sort into v_group, v_sort
    from public.v_balances b
   where b.account_id = p_account and b.archived_at is null;
  if not found then
    raise exception 'Счёт не найден или в архиве';
  end if;

  select b.account_id, b.sort into v_other, v_other_sort
    from public.v_balances b
   where b.group_key = v_group
     and b.archived_at is null
     and b.account_id <> p_account
     and ((p_dir < 0 and b.sort < v_sort) or (p_dir > 0 and b.sort > v_sort))
   order by case when p_dir < 0 then -b.sort else b.sort end
   limit 1;
  if not found then
    return;   -- уже первый/последний в группе
  end if;

  update public.accounts set sort = v_other_sort where id = p_account;
  update public.accounts set sort = v_sort       where id = v_other;
end
$$;

-- ---------------------------------------------------------------------
-- Экспорт: все операции, CSV-текст. Разделитель «;», дробная часть через запятую,
-- даты ГГГГ-ММ-ДД, текст в кавычках — так файл сразу открывается в русском Excel,
-- а Power BI читает его с локалью «Русский». Суммы — как записаны (без знака),
-- смысл задаёт колонка «Вид»; пересчёт в RUB и THB — по курсу на дату операции.
-- ---------------------------------------------------------------------
create or replace function public.export_csv()
returns text
language sql
stable
security invoker
set search_path = ''
as $$
  with q as (
    select o.*,
           c.kind as category_kind
      from public.v_ops o
      left join public.categories c on c.id = o.category_id
  ),
  -- текст: в кавычках, кавычки внутри удваиваются; число: точка → запятая
  rows as (
    select q.op_date, q.created_at,
      concat_ws(';',
        to_char(q.op_date, 'YYYY-MM-DD'),
        case q.kind when 'expense' then '"Расход"' when 'income' then '"Доход"' when 'transfer' then '"Перевод"'
                    when 'opening' then '"Начальный остаток"' when 'adjustment' then '"Корректировка"' end,
        '"' || replace(coalesce(q.category_name, ''), '"', '""') || '"',
        case q.spend_type when 'mandatory' then '"Обязательные"' when 'extra' then '"Дополнительные"'
                          when 'fun' then '"Развлечение"' when 'optional' then '"Необязательные"' else '""' end,
        '"' || replace(q.account_name, '"', '""') || '"',
        replace(q.amount::text, '.', ','),
        q.currency,
        coalesce(replace(q.amount_acc::text, '.', ','), ''),
        q.account_currency,
        '"' || replace(coalesce(q.to_account_name, ''), '"', '""') || '"',
        coalesce(replace(q.to_amount::text, '.', ','), ''),
        coalesce(q.to_currency, ''),
        coalesce(replace(q.amount_rub::text, '.', ','), ''),
        coalesce(replace(q.amount_thb::text, '.', ','), ''),
        '"' || replace(replace(replace(coalesce(q.comment, ''), '"', '""'), chr(13), ' '), chr(10), ' ') || '"',
        case when q.parent_id is not null then '"Комиссия перевода"' else '""' end,
        q.id::text
      ) as line
      from q
  )
  select 'Дата;Вид;Категория;Тип расходов;Счёт;Сумма;Валюта;Сумма в валюте счёта;Валюта счёта;'
         || 'Счёт зачисления;Сумма зачисления;Валюта зачисления;Сумма в RUB;Сумма в THB;Комментарий;Примечание;ID'
         || chr(13) || chr(10)
         || coalesce(string_agg(r.line, chr(13) || chr(10) order by r.op_date, r.created_at), '')
    from rows r;
$$;

-- ---------------------------------------------------------------------
-- Права: только authenticated
-- ---------------------------------------------------------------------
revoke execute on function
  public.save_category(uuid, text, text, text, text),
  public.move_account(uuid, int),
  public.export_csv()
  from anon, public;
grant execute on function
  public.save_category(uuid, text, text, text, text),
  public.move_account(uuid, int),
  public.export_csv()
  to authenticated, service_role;

commit;
