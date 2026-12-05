-- =====================================================================
-- 005_account_service.sql — «Поправить остаток» и архивирование счёта (этап 4б)
--
-- adjust_balance(): пользователь вводит фактический остаток из банка,
--   база сама считает разницу с остатком в приложении и записывает её
--   видимой операцией (раздел 2, принцип 2 ТЗ).
-- archive_account(): архивировать можно только счёт с нулевым остатком (7.4).
--
-- Запуск: SQL Editor → вставить файл целиком → Run. Повторный запуск безопасен.
-- =====================================================================

begin;

-- ---------------------------------------------------------------------
-- Поправить остаток.
--   p_actual      — фактический остаток в валюте счёта
--   p_date        — дата телефона
--   p_as_interest — записать положительную разницу доходом «Проценты»
--                   (по умолчанию для накопительных счетов); отрицательная
--                   разница всегда записывается корректировкой
-- Возвращает разницу (0 — остаток уже совпадал, ничего не записано).
-- ---------------------------------------------------------------------
create or replace function public.adjust_balance(
  p_account     uuid,
  p_actual      numeric,
  p_date        date,
  p_as_interest boolean default false
)
returns numeric
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_user    uuid := auth.uid();
  v_balance numeric;
  v_cur     text;
  v_diff    numeric;
  v_cat     uuid;
begin
  if v_user is null then
    raise exception 'Нужно войти в аккаунт';
  end if;

  select b.balance, b.currency into v_balance, v_cur
    from public.v_balances b
   where b.account_id = p_account and b.user_id = v_user;
  if not found then
    raise exception 'Счёт не найден';
  end if;

  v_diff := round(p_actual - v_balance, 2);
  if v_diff = 0 then
    return 0;
  end if;

  if p_as_interest and v_diff > 0 then
    select c.id into v_cat from public.categories c
     where c.user_id = v_user and c.system_key = 'interest';
  end if;

  if v_cat is not null then
    insert into public.operations (id, user_id, op_date, kind, account_id, amount, currency, category_id, comment)
    values (gen_random_uuid(), v_user, coalesce(p_date, current_date), 'income', p_account, v_diff, v_cur, v_cat,
            'Поправка остатка');
  else
    insert into public.operations (id, user_id, op_date, kind, account_id, amount, currency)
    values (gen_random_uuid(), v_user, coalesce(p_date, current_date), 'adjustment', p_account, v_diff, v_cur);
  end if;

  return v_diff;
end
$$;

-- ---------------------------------------------------------------------
-- Архивировать счёт: только с нулевым остатком.
-- Архивный счёт исчезает из списка счетов и из выбора при вводе,
-- но его операции остаются в ленте и отчётах.
-- ---------------------------------------------------------------------
create or replace function public.archive_account(p_account uuid)
returns void
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_balance numeric;
  v_cur     text;
begin
  select b.balance, b.currency into v_balance, v_cur
    from public.v_balances b
   where b.account_id = p_account and b.user_id = auth.uid();
  if not found then
    raise exception 'Счёт не найден';
  end if;
  if v_balance <> 0 then
    raise exception 'Архивировать можно только счёт с нулевым остатком (сейчас % %)', v_balance, v_cur;
  end if;
  update public.accounts set archived_at = now() where id = p_account and archived_at is null;
end
$$;

revoke execute on function public.adjust_balance(uuid, numeric, date, boolean) from anon, public;
grant execute on function public.adjust_balance(uuid, numeric, date, boolean) to authenticated, service_role;
revoke execute on function public.archive_account(uuid) from anon, public;
grant execute on function public.archive_account(uuid) to authenticated, service_role;

commit;
