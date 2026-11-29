-- =====================================================================
-- Проверка 001_init.sql на выдуманных данных (этап 1).
-- НЕ миграция: запускается вручную в SQL Editor после 001_init.sql.
--
-- Что делает:
--   1. Создаёт стартовые категории (если их ещё нет) — они настоящие, остаются.
--   2. Удаляет прошлые тестовые данные (скрипт можно запускать повторно).
--   3. Заводит 3 тестовых счёта «TEST …», тестовые курсы за сентябрь—октябрь 2026,
--      операции и лимиты, итоги которых посчитаны вручную (см. комментарии).
--   4. Выводит таблицу «проверка | ожидаемое | фактическое | ok».
-- В колонке ok должны быть только ✅.
-- После проверки запустить 001_cleanup.sql.
--
-- Тестовые курсы (рублей за единицу):
--   01.09.2026: THB 2,5   CNY 11   USD 80
--   01.10.2026: THB 2,4   CNY 11
-- =====================================================================

do $$
declare
  u        uuid := (select id from auth.users order by created_at limit 1);
  a_cash   uuid := 'aaaaaaaa-0000-4000-8000-000000000001';  -- TEST Наличка, THB
  a_cny    uuid := 'aaaaaaaa-0000-4000-8000-000000000002';  -- TEST Юань, CNY
  a_rub    uuid := 'aaaaaaaa-0000-4000-8000-000000000003';  -- TEST Рубли, RUB
  c_food   uuid;
  c_cafe   uuid;
  c_taxi   uuid;
  c_pharm  uuid;
  c_fee    uuid;
  c_salary uuid;
begin
  if u is null then
    raise exception 'В auth.users нет пользователя — сначала создайте его (этап 0)';
  end if;

  perform public.create_default_categories(u);

  -- уборка прошлого запуска
  delete from public.operations
   where account_id in (a_cash, a_cny, a_rub) or to_account_id in (a_cash, a_cny, a_rub);
  delete from public.budgets  where user_id = u and valid_from in ('2026-09-01', '2026-10-01');
  delete from public.accounts where id in (a_cash, a_cny, a_rub);
  delete from public.rates    where rate_date in ('2026-09-01', '2026-10-01');

  select id into c_food   from public.categories where user_id = u and name = 'Продукты';
  select id into c_cafe   from public.categories where user_id = u and name = 'Кафе';
  select id into c_taxi   from public.categories where user_id = u and name = 'Такси';
  select id into c_pharm  from public.categories where user_id = u and name = 'Аптеки';
  select id into c_salary from public.categories where user_id = u and name = 'Зарплата';
  select id into c_fee    from public.categories where user_id = u and system_key = 'bank_fee';

  insert into public.rates (rate_date, currency, rub_per_unit) values
    ('2026-09-01', 'THB', 2.5), ('2026-09-01', 'CNY', 11), ('2026-09-01', 'USD', 80),
    ('2026-10-01', 'THB', 2.4), ('2026-10-01', 'CNY', 11);

  insert into public.accounts (id, user_id, name, currency, kind, sort) values
    (a_cash, u, 'TEST Наличка', 'THB', 'cash', 901),
    (a_cny,  u, 'TEST Юань',    'CNY', 'card', 902),
    (a_rub,  u, 'TEST Рубли',   'RUB', 'card', 903);

  insert into public.operations
    (id, user_id, op_date, kind, account_id, amount, currency, amount_acc, category_id, to_account_id, to_amount, comment)
  values
    -- начальные остатки
    ('eeeeeeee-0000-4000-8000-000000000001', u, '2026-09-01', 'opening', a_cash, 10000, 'THB', null, null, null, null, 'TEST'),
    ('eeeeeeee-0000-4000-8000-000000000002', u, '2026-09-01', 'opening', a_cny,   1000, 'CNY', null, null, null, null, 'TEST'),
    ('eeeeeeee-0000-4000-8000-000000000003', u, '2026-09-01', 'opening', a_rub,  50000, 'RUB', null, null, null, null, 'TEST'),
    -- сентябрь
    -- продукты наличкой: ฿500
    ('eeeeeeee-0000-4000-8000-000000000004', u, '2026-09-05', 'expense', a_cash, 500, 'THB', null, c_food, null, null, 'TEST'),
    -- кафе ฿300 юаневой картой, точное списание ¥66
    ('eeeeeeee-0000-4000-8000-000000000005', u, '2026-09-10', 'expense', a_cny,  300, 'THB', 66,   c_cafe, null, null, 'TEST'),
    -- такси ฿110 юаневой картой без точной суммы → ¥ = 110 × 2,5 / 11 = 25,00
    ('eeeeeeee-0000-4000-8000-000000000006', u, '2026-09-12', 'expense', a_cny,  110, 'THB', null, c_taxi, null, null, 'TEST'),
    -- зарплата ₽25 000 → ฿10 000
    ('eeeeeeee-0000-4000-8000-000000000007', u, '2026-09-15', 'income',  a_rub, 25000, 'RUB', null, c_salary, null, null, 'TEST'),
    -- покупка юаней: −₽11 000 с рублёвого, +¥1 000 на юаневый (не расход)
    ('eeeeeeee-0000-4000-8000-000000000008', u, '2026-09-20', 'transfer', a_rub, 11000, 'RUB', null, null, a_cny, 1000, 'TEST'),
    -- корректировка налички −฿100
    ('eeeeeeee-0000-4000-8000-000000000010', u, '2026-09-30', 'adjustment', a_cash, -100, 'THB', null, null, null, null, 'TEST'),
    -- октябрь
    -- продукты наличкой ฿1 200
    ('eeeeeeee-0000-4000-8000-000000000011', u, '2026-10-03', 'expense', a_cash, 1200, 'THB', null, c_food, null, null, 'TEST'),
    -- аптека ₽2 400 рублёвой картой → ฿ = 2 400 / 2,4 = 1 000
    ('eeeeeeee-0000-4000-8000-000000000012', u, '2026-10-05', 'expense', a_rub,  2400, 'RUB', null, c_pharm, null, null, 'TEST');

  -- комиссия банка ₽50 за покупку юаней (ссылается на перевод) → ฿20
  insert into public.operations
    (id, user_id, op_date, kind, account_id, amount, currency, category_id, parent_id, comment)
  values
    ('eeeeeeee-0000-4000-8000-000000000009', u, '2026-09-20', 'expense', a_rub, 50, 'RUB', c_fee,
     'eeeeeeee-0000-4000-8000-000000000008', 'TEST');

  -- бюджет месяца ฿5 000 с сентября; лимиты: продукты ฿1 000, кафе ฿250 с сентября, кафе снят с октября
  insert into public.budgets (user_id, category_id, amount, currency, valid_from) values
    (u, null,   5000, 'THB', '2026-09-01'),
    (u, c_food, 1000, 'THB', '2026-09-01'),
    (u, c_cafe,  250, 'THB', '2026-09-01'),
    (u, c_cafe, null, 'THB', '2026-10-01');
end
$$;

-- ---------------------------------------------------------------------
-- Проверки: ожидаемое посчитано вручную
-- ---------------------------------------------------------------------
with
u as (select id from auth.users order by created_at limit 1),
bal as (select * from public.v_balances
         where account_id in ('aaaaaaaa-0000-4000-8000-000000000001',
                              'aaaaaaaa-0000-4000-8000-000000000002',
                              'aaaaaaaa-0000-4000-8000-000000000003')),
ms as (select * from public.v_month_summary where user_id = (select id from u)),
mc as (select * from public.v_month_categories where user_id = (select id from u)),
checks (check_name, expected, actual) as (values
  ('01 Остаток TEST Наличка, ฿ (10000−500−100−1200)',
     8200.00, (select balance from bal where name = 'TEST Наличка')),
  ('02 Остаток TEST Юань, ¥ (1000−66−25+1000)',
     1909.00, (select balance from bal where name = 'TEST Юань')),
  ('03 Остаток TEST Рубли, ₽ (50000+25000−11000−50−2400)',
     61550.00, (select balance from bal where name = 'TEST Рубли')),
  ('04 Всего на тест-счетах в ₽ (8200×2,4 + 1909×11 + 61550)',
     102229.00, (select sum(balance_rub) from bal)),
  ('05 Сентябрь: расходы, ฿ (500+300+110+20; перевод не расход)',
     930.00, (select expense_thb from ms where month = '2026-09-01')),
  ('06 Сентябрь: доходы, ₽',
     25000.00, (select income_rub from ms where month = '2026-09-01')),
  ('07 Сентябрь: доходы, ฿ (25000 / 2,5)',
     10000.00, (select income_thb from ms where month = '2026-09-01')),
  ('08 Сентябрь: операций (без начальных остатков и корректировок)',
     6, (select ops_count from ms where month = '2026-09-01')),
  ('09 Сентябрь: бюджет месяца, ฿',
     5000.00, (select budget_thb from ms where month = '2026-09-01')),
  ('10 Сентябрь: сравнения нет — в августе нет операций (ожидаем пусто)',
     null, (select change_pct from ms where month = '2026-09-01')),
  ('11 Октябрь: расходы, ฿ (1200 + 2400/2,4)',
     2200.00, (select expense_thb from ms where month = '2026-10-01')),
  ('12 Октябрь: бюджет месяца действует дальше, ฿',
     5000.00, (select budget_thb from ms where month = '2026-10-01')),
  ('13 Октябрь к сентябрю, % (2200/930 − 1)',
     136.56, (select change_pct from ms where month = '2026-10-01')),
  ('14 Сентябрь: Продукты, доля расходов, % (500/930)',
     53.76, (select share_pct from mc where month = '2026-09-01' and category_name = 'Продукты')),
  ('15 Сентябрь: Продукты, % лимита (500/1000)',
     50.00, (select limit_pct from mc where month = '2026-09-01' and category_name = 'Продукты')),
  ('16 Сентябрь: Кафе, % лимита (300/250)',
     120.00, (select limit_pct from mc where month = '2026-09-01' and category_name = 'Кафе')),
  ('17 Октябрь: лимит Продуктов перешёл с сентября, ฿',
     1000.00, (select limit_thb from mc where month = '2026-10-01' and category_name = 'Продукты')),
  ('18 Октябрь: Продукты сверх лимита, ฿ (1000−1200)',
     -200.00, (select limit_left_thb from mc where month = '2026-10-01' and category_name = 'Продукты')),
  ('19 Октябрь: лимит Кафе снят и трат нет — строки нет',
     0, (select count(*) from mc where month = '2026-10-01' and category_name = 'Кафе')),
  ('20 Октябрь: Аптеки без лимита, потрачено ฿',
     1000.00, (select spent_thb from mc where month = '2026-10-01' and category_name = 'Аптеки')),
  ('21 Таблиц с включённым RLS (из 5)',
     5, (select count(*) from pg_tables
          where schemaname = 'public'
            and tablename in ('accounts', 'categories', 'operations', 'rates', 'budgets')
            and rowsecurity)),
  ('22 Views с security_invoker (из 5)',
     5, (select count(*) from pg_class
          where relnamespace = 'public'::regnamespace
            and relname in ('v_legs', 'v_balances', 'v_ops', 'v_month_categories', 'v_month_summary')
            and 'security_invoker=true' = any (reloptions))),
  ('23 Таблиц и views, к которым у anon есть доступ (ожидаем 0)',
     0, (select count(*) from information_schema.role_table_grants
          where grantee = 'anon' and table_schema = 'public')),
  ('24 Стартовых категорий',
     32, (select count(*) from public.categories where user_id = (select id from u)))
)
select check_name                                   as "проверка",
       expected                                     as "ожидаемое",
       actual                                       as "фактическое",
       case when expected is not distinct from actual then '✅' else '❌' end as ok
  from checks
 order by check_name;
