-- =====================================================================
-- 004_categories_v2.sql — новый набор категорий (05.12.2026)
--
-- Переименования: Авиабилеты → Билеты, Аренда жилья → Аренда,
--   Комиссии банков → Комиссии, Товары для дома → Ремонт.
-- Смена типа: Подписки → необязательные, Красота → дополнительные
--   (тип — свойство категории, поэтому вся история переразмечается сама).
-- Слияния (операции и лимиты переносятся, исходная категория удаляется):
--   Залог → Аренда, Связь → Интернет, Страховка квартиры → Страховки.
-- Новые: Авто и Спорт (дополнительные), Медицина (обязательные), Отпуск (развлечение).
-- Стартовый набор create_default_categories() приведён к тому же списку.
--
-- Запуск: SQL Editor → вставить файл целиком → Run. Повторный запуск ничего не меняет.
-- =====================================================================

begin;

-- ---------------------------------------------------------------------
-- 1. Переименования и смена типа
-- ---------------------------------------------------------------------
update public.categories set name = 'Билеты'                 where name = 'Авиабилеты';
update public.categories set name = 'Аренда'                 where name = 'Аренда жилья';
update public.categories set name = 'Комиссии'               where system_key = 'bank_fee' and name = 'Комиссии банков';
update public.categories set name = 'Ремонт', icon = 'tool'  where name = 'Товары для дома';
update public.categories set spend_type = 'optional', sort = 415 where name = 'Подписки' and kind = 'expense';
update public.categories set spend_type = 'extra',    sort = 270 where name = 'Красота'  and kind = 'expense';

-- ---------------------------------------------------------------------
-- 2. Слияния: сначала переносим операции и лимиты, потом удаляем категорию
-- ---------------------------------------------------------------------
do $$
declare
  r    record;
  v_to uuid;
begin
  for r in
    select c.id, c.user_id, m.to_name
      from public.categories c
      join (values ('Залог', 'Аренда'),
                   ('Связь', 'Интернет'),
                   ('Страховка квартиры', 'Страховки')) as m(from_name, to_name)
        on c.name = m.from_name and c.kind = 'expense'
  loop
    select id into v_to
      from public.categories
     where user_id = r.user_id and name = r.to_name and kind = 'expense';
    if v_to is null then
      continue;   -- целевой категории нет — ничего не трогаем
    end if;

    update public.operations set category_id = v_to where category_id = r.id;

    -- лимит на тот же месяц у целевой категории уже есть — лимит исходной не переносим
    delete from public.budgets b
     where b.category_id = r.id
       and exists (select 1 from public.budgets b2
                    where b2.user_id = b.user_id and b2.category_id = v_to and b2.valid_from = b.valid_from);
    update public.budgets set category_id = v_to where category_id = r.id;

    delete from public.categories where id = r.id;
  end loop;
end
$$;

-- ---------------------------------------------------------------------
-- 3. Новые категории — каждому пользователю, у которого уже есть категории
-- ---------------------------------------------------------------------
insert into public.categories (user_id, name, kind, spend_type, icon, sort)
select u.user_id, v.name, 'expense', v.spend_type, v.icon, v.sort
  from (select distinct user_id from public.categories) u
 cross join (values ('Медицина', 'mandatory', 'medical',  85),
                    ('Авто',     'extra',     'fuel',     235),
                    ('Спорт',    'extra',     'dumbbell', 280),
                    ('Отпуск',   'fun',       'suitcase', 340)) as v(name, spend_type, icon, sort)
 where not exists (select 1 from public.categories c
                    where c.user_id = u.user_id and c.name = v.name and c.kind = 'expense');

-- ---------------------------------------------------------------------
-- 4. Стартовый набор для нового пользователя — тот же список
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
    ('Продукты',      'expense', 'mandatory', 'cart',        null,        10),
    ('Аренда',        'expense', 'mandatory', 'home',        null,        20),
    ('ЖКХ',           'expense', 'mandatory', 'bolt',        null,        40),
    ('Интернет',      'expense', 'mandatory', 'wifi',        null,        50),
    ('Налоги',        'expense', 'mandatory', 'receipt',     null,        60),
    ('Аптеки',        'expense', 'mandatory', 'pill',        null,        80),
    ('Медицина',      'expense', 'mandatory', 'medical',     null,        85),
    ('Визы',          'expense', 'mandatory', 'passport',    null,        90),
    ('Обучение',      'expense', 'mandatory', 'book',        null,       100),
    ('Страховки',     'expense', 'mandatory', 'shield',      null,       110),
    ('Комиссии',      'expense', 'mandatory', 'bank',        'bank_fee', 130),
    -- расходы · дополнительные
    ('Кафе',          'expense', 'extra',     'coffee',      null,       210),
    ('Такси',         'expense', 'extra',     'car',         null,       220),
    ('Ремонт',        'expense', 'extra',     'tool',        null,       230),
    ('Авто',          'expense', 'extra',     'fuel',        null,       235),
    ('Одежда',        'expense', 'extra',     'shirt',       null,       250),
    ('Билеты',        'expense', 'extra',     'plane',       null,       260),
    ('Красота',       'expense', 'extra',     'sparkles',    null,       270),
    ('Спорт',         'expense', 'extra',     'dumbbell',    null,       280),
    -- расходы · развлечение
    ('Массаж',        'expense', 'fun',       'spa',         null,       310),
    ('Развлечения',   'expense', 'fun',       'ticket',      null,       320),
    ('Пляж',          'expense', 'fun',       'umbrella',    null,       330),
    ('Отпуск',        'expense', 'fun',       'suitcase',    null,       340),
    -- расходы · необязательные
    ('Чаевые',        'expense', 'optional',  'coins',       null,       410),
    ('Подписки',      'expense', 'optional',  'repeat',      null,       415),
    ('Электроника',   'expense', 'optional',  'device',      null,       430),
    ('Прочее',        'expense', 'optional',  'dots',        null,       440),
    -- доходы
    ('Сдача квартир', 'income',  null,        'building',    null,       510),
    ('Зарплата',      'income',  null,        'briefcase',   null,       520),
    ('Премия',        'income',  null,        'star',        null,       530),
    ('Кэшбэк',        'income',  null,        'percent',     null,       540),
    ('Подарки',       'income',  null,        'gift',        null,       550),
    ('Проценты',      'income',  null,        'trending-up', 'interest', 560)
  ) as v(name, kind, spend_type, icon, system_key, sort);

  get diagnostics v_count = row_count;
  return v_count;
end
$$;

revoke execute on function public.create_default_categories(uuid) from anon, public;
grant execute on function public.create_default_categories(uuid) to authenticated, service_role;

commit;
