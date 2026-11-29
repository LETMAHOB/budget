-- =====================================================================
-- 001_init.sql — начальная схема приложения «Бюджет»
--
-- Что внутри:
--   1. Таблицы: accounts, categories, operations, rates, budgets
--   2. Индексы
--   3. Функции пересчёта валют: rate_on, fx, op_amount_acc
--   4. Триггеры: проверка операций, защита служебных категорий
--   5. Функция стартовых категорий create_default_categories
--   6. Представления: v_legs, v_balances, v_ops, v_month_categories, v_month_summary
--   7. RLS и права: данные видит только вошедший владелец, у anon прав нет
--
-- Запуск: Supabase → SQL Editor → New query → вставить файл целиком → Run.
-- Повторный запуск безопасен: всё создаётся через if not exists / or replace.
-- Уже применённую миграцию не редактируем — изменения пишем в 002_….sql.
-- =====================================================================

begin;

-- ---------------------------------------------------------------------
-- 1. Таблицы
-- ---------------------------------------------------------------------

-- Счета
create table if not exists public.accounts (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null default auth.uid() references auth.users on delete cascade,
  name        text not null check (length(trim(name)) > 0),
  currency    text not null check (currency ~ '^[A-Z]{3}$'),
  kind        text not null check (kind in ('card', 'cash', 'savings')),
  sort        int  not null default 0,
  archived_at timestamptz,
  created_at  timestamptz not null default now()
);

-- Категории. Тип расходов — свойство категории, не операции.
-- system_key помечает служебные категории, которые ищет приложение:
--   'bank_fee' — «Комиссии банков» (комиссия из перевода)
--   'interest' — «Проценты» (корректировка накопительного счёта)
-- Их можно переименовать, но нельзя удалить или архивировать.
create table if not exists public.categories (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null default auth.uid() references auth.users on delete cascade,
  name        text not null check (length(trim(name)) > 0),
  kind        text not null check (kind in ('expense', 'income')),
  spend_type  text check (spend_type in ('mandatory', 'extra', 'fun', 'optional')),
  icon        text,
  system_key  text check (system_key in ('bank_fee', 'interest')),
  sort        int  not null default 0,
  archived_at timestamptz,
  created_at  timestamptz not null default now(),
  constraint categories_spend_type check ((kind = 'expense') = (spend_type is not null)),
  constraint categories_system_key_unique unique (user_id, system_key)
);

-- Операции — единственный источник правды.
-- id генерирует телефон (офлайн-очередь, защита от дублей), поэтому без default.
create table if not exists public.operations (
  id            uuid primary key,
  user_id       uuid not null default auth.uid() references auth.users on delete cascade,
  op_date       date not null,
  kind          text not null check (kind in ('expense', 'income', 'transfer', 'opening', 'adjustment')),
  account_id    uuid not null references public.accounts,
  amount        numeric(14,2) not null,
  currency      text not null check (currency ~ '^[A-Z]{3}$'),
  amount_acc    numeric(14,2),
  category_id   uuid references public.categories,
  to_account_id uuid references public.accounts,
  to_amount     numeric(14,2),
  parent_id     uuid references public.operations on delete cascade,
  comment       text,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),

  -- expense / income / transfer — сумма > 0; adjustment — не ноль; opening — любая
  constraint operations_amount_sign check (
    case
      when kind in ('expense', 'income', 'transfer') then amount > 0
      when kind = 'adjustment' then amount <> 0
      else true
    end),
  -- категория обязательна для expense/income и запрещена для остальных
  constraint operations_category check ((kind in ('expense', 'income')) = (category_id is not null)),
  -- у перевода обязательны счёт-получатель и сумма зачисления, у остальных их нет
  constraint operations_transfer_fields check (
    case
      when kind = 'transfer' then to_account_id is not null and to_amount is not null
      else to_account_id is null and to_amount is null
    end),
  constraint operations_transfer_accounts check (to_account_id is null or to_account_id <> account_id),
  constraint operations_to_amount check (to_amount is null or to_amount > 0),
  -- точная сумма в валюте счёта — только для расходов и доходов
  constraint operations_amount_acc check (amount_acc is null or (kind in ('expense', 'income') and amount_acc > 0)),
  -- ссылка на перевод — только у комиссии (расход)
  constraint operations_parent check (parent_id is null or kind = 'expense')
);

-- Курсы ЦБ: сколько рублей стоит 1 единица валюты. RUB не хранится (всегда 1).
create table if not exists public.rates (
  rate_date    date not null,
  currency     text not null check (currency ~ '^[A-Z]{3}$' and currency <> 'RUB'),
  rub_per_unit numeric(14,6) not null check (rub_per_unit > 0),
  primary key (rate_date, currency)
);

-- Бюджет месяца (category_id is null) и лимиты категорий.
-- Строка действует с valid_from (1-е число) и дальше, пока не появится более новая.
-- amount is null = «лимит снят с этого месяца».
create table if not exists public.budgets (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null default auth.uid() references auth.users on delete cascade,
  category_id uuid references public.categories on delete cascade,
  amount      numeric(14,2) check (amount is null or amount > 0),
  currency    text not null default 'THB' check (currency ~ '^[A-Z]{3}$'),
  valid_from  date not null check (valid_from = date_trunc('month', valid_from)::date),
  created_at  timestamptz not null default now(),
  -- не больше одной строки на категорию (или на бюджет месяца) в месяц;
  -- повторное изменение в том же месяце — upsert по этому ключу
  constraint budgets_one_per_month unique nulls not distinct (user_id, category_id, valid_from)
);

-- ---------------------------------------------------------------------
-- 2. Индексы
-- ---------------------------------------------------------------------
create index if not exists accounts_user_idx      on public.accounts (user_id);
create index if not exists categories_user_idx    on public.categories (user_id);
create index if not exists operations_user_date   on public.operations (user_id, op_date);
create index if not exists operations_account_idx on public.operations (account_id);
create index if not exists operations_to_acc_idx  on public.operations (to_account_id);
create index if not exists operations_cat_idx     on public.operations (category_id);
create index if not exists operations_parent_idx  on public.operations (parent_id);
create index if not exists budgets_category_idx   on public.budgets (category_id);

-- ---------------------------------------------------------------------
-- 3. Функции пересчёта валют (вся валютная логика — только здесь)
-- ---------------------------------------------------------------------

-- Курс валюты на дату: последний известный на эту дату или раньше.
-- Выходные ЦБ не публикует — берётся пятничный. RUB = 1. Нет курса — null.
create or replace function public.rate_on(p_currency text, p_date date)
returns numeric
language sql stable
set search_path = ''
as $$
  select case
    when p_currency = 'RUB' then 1::numeric
    else (select r.rub_per_unit
            from public.rates r
           where r.currency = p_currency
             and r.rate_date <= p_date
           order by r.rate_date desc
           limit 1)
  end
$$;

-- Пересчёт суммы из одной валюты в другую через рубли, с округлением до копеек.
create or replace function public.fx(p_amount numeric, p_from text, p_to text, p_date date)
returns numeric
language sql stable
set search_path = ''
as $$
  select case
    when p_amount is null then null
    when p_from = p_to then p_amount
    else round(p_amount * public.rate_on(p_from, p_date) / public.rate_on(p_to, p_date), 2)
  end
$$;

-- Сумма операции в валюте счёта (раздел 5.2 ТЗ):
-- валюта совпадает — amount; иначе amount_acc; если он пуст — пересчёт по курсу на дату.
create or replace function public.op_amount_acc(
  p_amount numeric, p_currency text, p_amount_acc numeric, p_acc_currency text, p_date date)
returns numeric
language sql stable
set search_path = ''
as $$
  select case
    when p_currency = p_acc_currency then p_amount
    when p_amount_acc is not null then p_amount_acc
    else public.fx(p_amount, p_currency, p_acc_currency, p_date)
  end
$$;

-- ---------------------------------------------------------------------
-- 4. Триггеры
-- ---------------------------------------------------------------------

-- Проверки операций, которые нельзя выразить check-ограничением
-- (нужно заглянуть в другие таблицы). Ловят ошибки приложения до записи.
create or replace function public.operations_validate()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_acc_currency text;
  v_to_currency  text;
  v_cat_kind     text;
  v_parent_kind  text;
begin
  -- счёт существует и принадлежит тому же пользователю
  select a.currency into v_acc_currency
    from public.accounts a
   where a.id = new.account_id and a.user_id = new.user_id;
  if v_acc_currency is null then
    raise exception 'Счёт % не найден', new.account_id;
  end if;

  -- перевод, начальный остаток и корректировка — всегда в валюте счёта
  if new.kind in ('transfer', 'opening', 'adjustment') and new.currency <> v_acc_currency then
    raise exception 'Операция «%»: валюта суммы (%) должна совпадать с валютой счёта (%)',
      new.kind, new.currency, v_acc_currency;
  end if;

  -- точная сумма в валюте счёта нужна, только если валюты различаются
  if new.amount_acc is not null and new.currency = v_acc_currency then
    raise exception 'amount_acc заполняется, только если валюта операции отличается от валюты счёта';
  end if;

  -- категория своя и подходит по типу (расходная для расхода, доходная для дохода)
  if new.kind in ('expense', 'income') then
    select c.kind into v_cat_kind
      from public.categories c
     where c.id = new.category_id and c.user_id = new.user_id;
    if v_cat_kind is null then
      raise exception 'Категория % не найдена', new.category_id;
    end if;
    if v_cat_kind <> new.kind then
      raise exception 'Категория типа «%» не подходит для операции «%»', v_cat_kind, new.kind;
    end if;
  end if;

  -- счёт-получатель перевода существует и свой
  if new.kind = 'transfer' then
    select a.currency into v_to_currency
      from public.accounts a
     where a.id = new.to_account_id and a.user_id = new.user_id;
    if v_to_currency is null then
      raise exception 'Счёт-получатель % не найден', new.to_account_id;
    end if;
  end if;

  -- комиссия ссылается только на перевод
  if new.parent_id is not null then
    select o.kind into v_parent_kind
      from public.operations o
     where o.id = new.parent_id and o.user_id = new.user_id;
    if v_parent_kind is distinct from 'transfer' then
      raise exception 'Комиссия может ссылаться только на перевод';
    end if;
  end if;

  if tg_op = 'UPDATE' then
    new.updated_at := now();
  end if;

  return new;
end
$$;

create or replace trigger operations_validate
  before insert or update on public.operations
  for each row execute function public.operations_validate();

-- Служебные категории: можно переименовать, сменить иконку, порядок и тип расходов;
-- нельзя удалить, архивировать, сменить system_key или вид (расход/доход).
create or replace function public.categories_protect()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'DELETE' then
    if old.system_key is not null then
      raise exception 'Служебную категорию «%» нельзя удалить, только переименовать', old.name;
    end if;
    return old;
  end if;

  if old.system_key is not null
     and (new.system_key is distinct from old.system_key
          or new.kind <> old.kind
          or new.archived_at is not null) then
    raise exception 'Служебную категорию «%» можно только переименовать', old.name;
  end if;

  return new;
end
$$;

create or replace trigger categories_protect
  before update or delete on public.categories
  for each row execute function public.categories_protect();

-- ---------------------------------------------------------------------
-- 5. Стартовые категории (раздел 8 ТЗ)
-- Вызывает приложение при первом входе: rpc('create_default_categories').
-- Если у пользователя уже есть хоть одна категория — ничего не делает и возвращает 0.
-- ---------------------------------------------------------------------
create or replace function public.create_default_categories(p_user_id uuid default auth.uid())
returns integer
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_count integer;
begin
  if p_user_id is null then
    raise exception 'Нужно войти в аккаунт';
  end if;

  if exists (select 1 from public.categories c where c.user_id = p_user_id) then
    return 0;
  end if;

  insert into public.categories (user_id, name, kind, spend_type, icon, system_key, sort)
  select p_user_id, v.name, v.kind, v.spend_type, v.icon, v.system_key, v.sort
  from (values
    -- расходы · обязательные
    ('Продукты',           'expense', 'mandatory', 'cart',        null,       10),
    ('Аренда жилья',       'expense', 'mandatory', 'home',        null,       20),
    ('Залог',              'expense', 'mandatory', 'key',         null,       30),
    ('ЖКХ',                'expense', 'mandatory', 'bolt',        null,       40),
    ('Интернет',           'expense', 'mandatory', 'wifi',        null,       50),
    ('Налоги',             'expense', 'mandatory', 'receipt',     null,       60),
    ('Связь',              'expense', 'mandatory', 'phone',       null,       70),
    ('Аптеки',             'expense', 'mandatory', 'pill',        null,       80),
    ('Визы',               'expense', 'mandatory', 'passport',    null,       90),
    ('Обучение',           'expense', 'mandatory', 'book',        null,      100),
    ('Страховки',          'expense', 'mandatory', 'shield',      null,      110),
    ('Страховка квартиры', 'expense', 'mandatory', 'shield-home', null,      120),
    ('Комиссии банков',    'expense', 'mandatory', 'bank',        'bank_fee',130),
    -- расходы · дополнительные
    ('Кафе',               'expense', 'extra',     'coffee',      null,      210),
    ('Такси',              'expense', 'extra',     'car',         null,      220),
    ('Товары для дома',    'expense', 'extra',     'sofa',        null,      230),
    ('Подписки',           'expense', 'extra',     'repeat',      null,      240),
    ('Одежда',             'expense', 'extra',     'shirt',       null,      250),
    ('Авиабилеты',         'expense', 'extra',     'plane',       null,      260),
    -- расходы · развлечение
    ('Массаж',             'expense', 'fun',       'spa',         null,      310),
    ('Развлечения',        'expense', 'fun',       'ticket',      null,      320),
    ('Пляж',               'expense', 'fun',       'umbrella',    null,      330),
    -- расходы · необязательные
    ('Чаевые',             'expense', 'optional',  'coins',       null,      410),
    ('Красота',            'expense', 'optional',  'sparkles',    null,      420),
    ('Электроника',        'expense', 'optional',  'device',      null,      430),
    ('Прочее',             'expense', 'optional',  'dots',        null,      440),
    -- доходы
    ('Сдача квартир',      'income',  null,        'building',    null,      510),
    ('Зарплата',           'income',  null,        'briefcase',   null,      520),
    ('Премия',             'income',  null,        'star',        null,      530),
    ('Кэшбэк',             'income',  null,        'percent',     null,      540),
    ('Подарки',            'income',  null,        'gift',        null,      550),
    ('Проценты',           'income',  null,        'trending-up', 'interest',560)
  ) as v(name, kind, spend_type, icon, system_key, sort);

  get diagnostics v_count = row_count;
  return v_count;
end
$$;

-- ---------------------------------------------------------------------
-- 6. Представления. security_invoker = true: view выполняется с правами
-- того, кто запрашивает, поэтому RLS таблиц под ним работает.
-- Валюта отчётов — бат (раздел 7 ТЗ): колонки *_thb.
-- ---------------------------------------------------------------------

-- 6.1. Ноги: каждая операция → движения по счетам в валюте счёта.
-- Перевод даёт две ноги: минус со счёта-источника, плюс на счёт-получатель.
create or replace view public.v_legs
with (security_invoker = true) as
select o.id         as op_id,
       o.user_id,
       o.op_date,
       o.kind,
       o.account_id,
       a.currency,
       case o.kind
         when 'expense'  then -public.op_amount_acc(o.amount, o.currency, o.amount_acc, a.currency, o.op_date)
         when 'income'   then  public.op_amount_acc(o.amount, o.currency, o.amount_acc, a.currency, o.op_date)
         when 'transfer' then -o.amount
         else o.amount                      -- opening / adjustment: сумма со знаком
       end          as amount
  from public.operations o
  join public.accounts a on a.id = o.account_id
union all
select o.id,
       o.user_id,
       o.op_date,
       o.kind,
       o.to_account_id,
       t.currency,
       o.to_amount
  from public.operations o
  join public.accounts t on t.id = o.to_account_id
 where o.kind = 'transfer';

-- 6.2. Остатки счетов = сумма ног. Эквиваленты — по последнему известному курсу.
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
       public.fx(coalesce(l.balance, 0), a.currency, 'CNY', current_date) as balance_cny
  from public.accounts a
  left join (select account_id, sum(amount) as balance
               from public.v_legs
              group by account_id) l on l.account_id = a.id;

-- 6.3. Операции для ленты и отчётов: с названиями, типом расходов
-- и суммой в батах и рублях по курсу на дату операции.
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
       public.fx(o.amount, o.currency, 'RUB', o.op_date) as amount_rub
  from public.operations o
  join public.accounts a        on a.id = o.account_id
  left join public.accounts t   on t.id = o.to_account_id
  left join public.categories c on c.id = o.category_id;

-- 6.4. Месяц × категория расходов: потрачено в батах, доля, лимит, % лимита.
-- Строка есть, если в месяце были траты по категории или на неё действует лимит.
-- Месяцы — все, где есть операции, плюс текущий.
create or replace view public.v_month_categories
with (security_invoker = true) as
with months as (
  select distinct user_id, date_trunc('month', op_date)::date as month
    from public.operations
  union
  select distinct user_id, date_trunc('month', current_date)::date
    from public.accounts
),
spent as (
  select user_id, date_trunc('month', op_date)::date as month, category_id,
         sum(amount_thb) as spent_thb
    from public.v_ops
   where kind = 'expense'
   group by 1, 2, 3
),
totals as (
  select user_id, month, sum(spent_thb) as total_thb
    from spent
   group by 1, 2
),
grid as (
  select m.user_id, m.month,
         c.id as category_id, c.name, c.icon, c.spend_type, c.sort, c.archived_at,
         (select public.fx(b.amount, b.currency, 'THB', m.month)
            from public.budgets b
           where b.user_id = m.user_id
             and b.category_id = c.id
             and b.valid_from <= m.month
           order by b.valid_from desc
           limit 1) as limit_thb
    from months m
    join public.categories c on c.user_id = m.user_id and c.kind = 'expense'
)
select g.month,
       g.user_id,
       g.category_id,
       g.name                                       as category_name,
       g.icon                                       as category_icon,
       g.spend_type,
       g.sort,
       g.archived_at,
       coalesce(s.spent_thb, 0)                     as spent_thb,
       round(100 * coalesce(s.spent_thb, 0) / nullif(t.total_thb, 0), 2) as share_pct,
       g.limit_thb,
       round(100 * coalesce(s.spent_thb, 0) / nullif(g.limit_thb, 0), 2) as limit_pct,
       g.limit_thb - coalesce(s.spent_thb, 0)       as limit_left_thb
  from grid g
  left join spent  s on s.user_id = g.user_id and s.month = g.month and s.category_id = g.category_id
  left join totals t on t.user_id = g.user_id and t.month = g.month
 where s.spent_thb is not null
    or g.limit_thb is not null;

-- 6.5. Итоги месяца: расходы, доходы, бюджет, сравнение с прошлым месяцем.
-- Сравнение: текущий месяц — с тем же числом прошлого месяца;
-- прошедший месяц — с прошлым месяцем целиком.
-- Если в прошлом месяце не было ни одной операции — сравнения нет (null).
create or replace view public.v_month_summary
with (security_invoker = true) as
with months as (
  select distinct user_id, date_trunc('month', op_date)::date as month
    from public.operations
  union
  select distinct user_id, date_trunc('month', current_date)::date
    from public.accounts
),
base as (
  select m.user_id,
         m.month,
         extract(day from (m.month + interval '1 month - 1 day'))::int as days_in_month,
         case
           when m.month = date_trunc('month', current_date)::date then extract(day from current_date)::int
           when m.month > current_date then 0
           else extract(day from (m.month + interval '1 month - 1 day'))::int
         end as days_passed
    from months m
),
exp_by_day as (
  select user_id, date_trunc('month', op_date)::date as month,
         extract(day from op_date)::int as day, sum(amount_thb) as thb
    from public.v_ops
   where kind = 'expense'
   group by 1, 2, 3
),
inc as (
  select user_id, date_trunc('month', op_date)::date as month,
         sum(amount_thb) as thb, sum(amount_rub) as rub
    from public.v_ops
   where kind = 'income'
   group by 1, 2
),
cnt as (
  select user_id, date_trunc('month', op_date)::date as month, count(*) as n
    from public.operations
   where kind in ('expense', 'income', 'transfer')
   group by 1, 2
),
calc as (
  select b.*,
         coalesce((select sum(e.thb) from exp_by_day e
                    where e.user_id = b.user_id and e.month = b.month), 0) as expense_thb,
         case
           when exists (select 1 from public.operations o
                         where o.user_id = b.user_id
                           and date_trunc('month', o.op_date)::date = (b.month - interval '1 month')::date)
           then coalesce((select sum(e.thb) from exp_by_day e
                           where e.user_id = b.user_id
                             and e.month = (b.month - interval '1 month')::date
                             and (b.days_passed = b.days_in_month or e.day <= b.days_passed)), 0)
         end as prev_expense_thb,
         (select public.fx(bu.amount, bu.currency, 'THB', b.month)
            from public.budgets bu
           where bu.user_id = b.user_id
             and bu.category_id is null
             and bu.valid_from <= b.month
           order by bu.valid_from desc
           limit 1) as budget_thb
    from base b
)
select c.month,
       c.user_id,
       c.days_in_month,
       c.days_passed,
       c.expense_thb,
       coalesce(i.thb, 0)                          as income_thb,
       coalesce(i.rub, 0)                          as income_rub,
       coalesce(n.n, 0)                            as ops_count,
       c.budget_thb,
       c.budget_thb - c.expense_thb                as budget_left_thb,
       c.prev_expense_thb,
       round(100 * (c.expense_thb / nullif(c.prev_expense_thb, 0) - 1), 2) as change_pct
  from calc c
  left join inc i on i.user_id = c.user_id and i.month = c.month
  left join cnt n on n.user_id = c.user_id and n.month = c.month;

-- ---------------------------------------------------------------------
-- 7. RLS и права
-- Права на таблицы выдаются явно и только роли authenticated (вошедший пользователь).
-- anon (запрос с публичным ключом без входа) не получает ничего.
-- RLS: каждый видит и меняет только строки, где user_id = его id.
-- ---------------------------------------------------------------------

alter table public.accounts   enable row level security;
alter table public.categories enable row level security;
alter table public.operations enable row level security;
alter table public.budgets    enable row level security;
alter table public.rates      enable row level security;

drop policy if exists accounts_own on public.accounts;
create policy accounts_own on public.accounts
  for all to authenticated
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()));

drop policy if exists categories_own on public.categories;
create policy categories_own on public.categories
  for all to authenticated
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()));

drop policy if exists operations_own on public.operations;
create policy operations_own on public.operations
  for all to authenticated
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()));

drop policy if exists budgets_own on public.budgets;
create policy budgets_own on public.budgets
  for all to authenticated
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()));

-- Курсы общие (у них нет владельца): вошедший пользователь читает и догружает их.
drop policy if exists rates_read on public.rates;
create policy rates_read on public.rates
  for select to authenticated
  using (true);

drop policy if exists rates_insert on public.rates;
create policy rates_insert on public.rates
  for insert to authenticated
  with check (true);

drop policy if exists rates_update on public.rates;
create policy rates_update on public.rates
  for update to authenticated
  using (true)
  with check (true);

-- Таблицы
revoke all on public.accounts, public.categories, public.operations, public.budgets, public.rates
  from anon, public;
grant select, insert, update, delete
  on public.accounts, public.categories, public.operations, public.budgets
  to authenticated;
grant select, insert, update on public.rates to authenticated;
grant all on public.accounts, public.categories, public.operations, public.budgets, public.rates
  to service_role;

-- Представления
revoke all on public.v_legs, public.v_balances, public.v_ops,
              public.v_month_categories, public.v_month_summary
  from anon, public;
grant select on public.v_legs, public.v_balances, public.v_ops,
                public.v_month_categories, public.v_month_summary
  to authenticated, service_role;

-- Функции (по умолчанию в Postgres их может вызывать кто угодно — закрываем)
revoke execute on function
  public.rate_on(text, date),
  public.fx(numeric, text, text, date),
  public.op_amount_acc(numeric, text, numeric, text, date),
  public.create_default_categories(uuid),
  public.operations_validate(),
  public.categories_protect()
  from anon, public;
grant execute on function
  public.rate_on(text, date),
  public.fx(numeric, text, text, date),
  public.op_amount_acc(numeric, text, numeric, text, date),
  public.create_default_categories(uuid)
  to authenticated, service_role;

commit;
