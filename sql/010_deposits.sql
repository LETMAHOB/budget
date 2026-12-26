-- 6.4. После 009, один раз. Перед запуском сохранить резервную копию.
-- Для отката вернуть клиент 6.3, таблицу оставить для сохранности данных.
begin;
create table public.deposits (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  bank text not null check (char_length(btrim(bank)) between 1 and 80),
  amount numeric(12,2) not null check (amount between 0.01 and 9999999999.99),
  rate numeric(7,4) not null check (rate between 0 and 100),
  opened_on date not null check (opened_on between date '1900-01-01' and date '9899-12-31'),
  term integer not null,
  unit text not null check ((unit='months' and term between 1 and 1200)
                        or (unit='days' and term between 1 and 36525)),
  archived boolean not null default false
);
comment on column public.deposits.amount is 'Сумма в RUB';
create index deposits_owner on public.deposits(user_id);
alter table public.deposits enable row level security;
revoke all on public.deposits from public, anon, authenticated;
grant select, insert(id,bank,amount,rate,opened_on,term,unit),
  update(bank,amount,rate,opened_on,term,unit,archived) on public.deposits to authenticated;
create policy deposits_own on public.deposits for all to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());
commit;
