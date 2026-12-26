-- 6.3. Перед запуском сохранить схему и данные. Выполнять один раз после 008.
-- Для возврата к приложению 6.2 оставить добавленные поля и таблицу на месте.
begin;
create table public.apartments (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  name text not null check (char_length(btrim(name)) between 1 and 40),
  unique(user_id, id)
);
create unique index apartments_user_name on public.apartments(user_id, lower(btrim(name)));
alter table public.apartments enable row level security;
revoke all on public.apartments from public, anon, authenticated;
grant select, insert(name), update(name) on public.apartments to authenticated;
create policy apartments_own on public.apartments for all to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());

-- Составной ключ запрещает привязку к квартире другого пользователя.
alter table public.operations add column apartment_id uuid,
  add constraint operations_apartment_owner foreign key (user_id, apartment_id)
    references public.apartments(user_id, id),
  add constraint operations_apartment_kind check
    (apartment_id is null or kind in ('income','expense'));

-- Сохраняем колонки 001 в прежнем порядке. feed() выбирает o.* из v_ops.
create or replace view public.v_ops
with (security_invoker = true) as
select o.id,
       o.user_id,
       o.op_date,
       o.kind,
       o.account_id,
       a.name           as account_name,
       a.currency       as account_currency,
       o.amount,
       o.currency,
       public.op_amount_acc(o.amount, o.currency, o.amount_acc, a.currency, o.op_date) as amount_acc,
       o.to_account_id,
       t.name           as to_account_name,
       t.currency       as to_currency,
       o.to_amount,
       o.category_id,
       c.name           as category_name,
       c.icon           as category_icon,
       c.spend_type,
       c.system_key,
       o.parent_id,
       o.comment,
       o.created_at,
       o.updated_at,
       public.fx(o.amount, o.currency, 'THB', o.op_date) as amount_thb,
       public.fx(o.amount, o.currency, 'RUB', o.op_date) as amount_rub,
       o.apartment_id
  from public.operations o
  join public.accounts a        on a.id = o.account_id
  left join public.accounts t   on t.id = o.to_account_id
  left join public.categories c on c.id = o.category_id;
commit;

-- Итоговая проверка структуры без вывода личных данных.
select
  (select relrowsecurity from pg_class where oid='public.apartments'::regclass) as rls_enabled,
  exists (select 1 from pg_policies where schemaname='public' and tablename='apartments' and policyname='apartments_own') as policy_ok,
  exists (select 1 from pg_constraint where conrelid='public.operations'::regclass and conname='operations_apartment_owner' and convalidated) as owner_key_ok,
  exists (select 1 from information_schema.columns where table_schema='public' and table_name='v_ops' and column_name='apartment_id') as view_ok,
  has_column_privilege('authenticated','public.apartments','name','INSERT') and
  has_column_privilege('authenticated','public.apartments','name','UPDATE') and
  has_column_privilege('authenticated','public.operations','apartment_id','INSERT') and
  has_column_privilege('authenticated','public.operations','apartment_id','UPDATE') as rights_ok;
