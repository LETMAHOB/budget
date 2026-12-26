-- Бюджет 6.5. Один раз после 010, из SQL Editor от postgres.
-- До запуска сохранить резервную копию. Нужен доступный pg_cron.
-- Откат: сначала остановить задачу (см. конец), затем вернуть клиент 6.4.
begin;
create extension if not exists pg_cron;

create table public.recurring_payments (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users on delete cascade,
  name text not null check (length(btrim(name)) between 1 and 80),
  amount numeric(14,2) not null check (amount between 0.01 and 999999999999.99),
  account_id uuid not null references public.accounts,
  category_id uuid not null references public.categories,
  currency text not null,
  frequency text not null check (frequency in ('monthly','yearly')),
  first_date date not null check (first_date between date '2000-01-01' and date '9899-12-31'),
  last_date date check (last_date between first_date and date '9899-12-31'),
  status text not null default 'active' check (status in ('active','paused','archived')),
  next_due date not null,
  created_at timestamptz not null default now(),
  unique(user_id,id)
);
create index recurring_due on public.recurring_payments(next_due) where status='active';

-- operation_id сохраняется даже после удаления расхода. Журнал не пересоздаёт его.
create table public.recurring_payment_runs (
  user_id uuid not null,
  payment_id uuid not null,
  due_date date not null,
  result text not null check (result in ('paid','insufficient','unavailable')),
  operation_id uuid unique,
  amount numeric(14,2) not null,
  currency text not null,
  processed_at timestamptz not null default now(),
  primary key(payment_id,due_date),
  foreign key(user_id,payment_id) references public.recurring_payments(user_id,id) on delete cascade,
  check ((result='paid') = (operation_id is not null))
);
alter table public.recurring_payments enable row level security;
alter table public.recurring_payment_runs enable row level security;
create policy recurring_own on public.recurring_payments for all to authenticated
  using (user_id=auth.uid()) with check (user_id=auth.uid());
create policy recurring_runs_own on public.recurring_payment_runs for select to authenticated
  using (user_id=auth.uid());
revoke all on public.recurring_payments, public.recurring_payment_runs from public,anon,authenticated;
grant select on public.recurring_payments, public.recurring_payment_runs to authenticated;
grant insert(id,name,amount,account_id,category_id,frequency,first_date,last_date),
      update(name,amount,account_id,category_id,frequency,first_date,last_date,status)
  on public.recurring_payments to authenticated;

-- Каждый раз считаем от исходной даты. После 28 февраля снова возможно 31 марта.
create function public.recurring_due(anchor_date date, freq text, lower_bound date)
returns date language plpgsql immutable strict set search_path='' as $$
declare
  step_months int := case when freq='yearly' then 12 else 1 end;
  n int := greatest(0, (extract(year from lower_bound)::int-extract(year from anchor_date)::int)*12
                +extract(month from lower_bound)::int-extract(month from anchor_date)::int);
  d date;
begin
  n := n / step_months * step_months;
  d := (anchor_date + make_interval(months=>n))::date;
  if d < lower_bound then d := (anchor_date + make_interval(months=>n+step_months))::date; end if;
  return d;
end $$;
revoke all on function public.recurring_due(date,text,date) from public,anon;
grant execute on function public.recurring_due(date,text,date) to authenticated;

create function public.check_recurring_payment() returns trigger
language plpgsql set search_path='' as $$
declare
  local_day date := (now() at time zone 'Asia/Bangkok')::date;
  prev_day date;
begin
  if tg_op='UPDATE' and new.status<>'active' then
    if (new.account_id,new.category_id,new.first_date,new.frequency) is distinct from
       (old.account_id,old.category_id,old.first_date,old.frequency) then raise exception 'Сначала возобнови платёж'; end if;
    return new;
  end if;
  select currency into new.currency from public.accounts
   where id=new.account_id and user_id=new.user_id and archived_at is null;
  if new.currency is null or not exists (
    select 1 from public.categories where id=new.category_id and user_id=new.user_id
      and kind='expense' and archived_at is null
  ) then raise exception 'Выбери действующий счёт и категорию расходов'; end if;
  if tg_op='INSERT' or new.first_date is distinct from old.first_date then
    if new.first_date <= local_day then raise exception 'Первое списание возможно с завтрашнего дня'; end if;
  end if;
  if tg_op='INSERT' or old.status<>'active' or new.first_date<>old.first_date or new.frequency<>old.frequency then
    select max(due_date) into prev_day from public.recurring_payment_runs where payment_id=new.id;
    new.next_due := public.recurring_due(new.first_date,new.frequency,
      greatest(local_day+1,(date_trunc('month',prev_day)+interval '1 month')::date));
  end if;
  return new;
end $$;
revoke all on function public.check_recurring_payment() from public,anon,authenticated;
create trigger recurring_validate before insert or update of name,amount,account_id,category_id,
  frequency,first_date,last_date,status on public.recurring_payments
  for each row execute function public.check_recurring_payment();

-- Только владелец задания может запускать обработку. Клиент не получает права запуска.
create function public.process_recurring_payments() returns void
language plpgsql security invoker set search_path='' as $$
declare
  cutoff date := ((now() at time zone 'Asia/Bangkok') - interval '5 minutes')::date;
  p public.recurring_payments%rowtype;
  available numeric;
  op uuid;
  outcome text;
begin
  if not pg_try_advisory_xact_lock(650011,1) then return; end if;
  if not exists (select from public.recurring_payments where status='active'
    and next_due<=cutoff and (last_date is null or next_due<=last_date)) then return; end if;
  -- На время проверки и вставки исключаем одновременную запись других движений.
  lock table public.operations in share row exclusive mode;
  loop
    select * into p from public.recurring_payments
     where status='active' and next_due<=cutoff and (last_date is null or next_due<=last_date)
     order by next_due,created_at,id limit 1 for update;
    exit when not found;
    op := null;
    if not exists (select from public.recurring_payment_runs where payment_id=p.id and due_date=p.next_due) then
      perform 1 from public.accounts where id=p.account_id and user_id=p.user_id
        and archived_at is null and currency=p.currency for share;
      if not found or not exists (select from public.categories where id=p.category_id
        and user_id=p.user_id and kind='expense' and archived_at is null) then
        outcome := 'unavailable';
      else
        select case when count(*)=count(amount) then coalesce(sum(amount),0) end into available
          from public.v_legs where account_id=p.account_id and user_id=p.user_id;
        if available is null then outcome := 'unavailable';
        elsif available < p.amount then outcome := 'insufficient';
        else
          op := gen_random_uuid();
          insert into public.operations(id,user_id,kind,op_date,account_id,category_id,amount,currency,comment)
          values(op,p.user_id,'expense',p.next_due,p.account_id,p.category_id,p.amount,p.currency,p.name);
          outcome := 'paid';
        end if;
      end if;
      insert into public.recurring_payment_runs(user_id,payment_id,due_date,result,operation_id,amount,currency)
        values(p.user_id,p.id,p.next_due,outcome,op,p.amount,p.currency);
    end if;
    update public.recurring_payments set next_due=public.recurring_due(p.first_date,p.frequency,p.next_due+1)
      where id=p.id;
  end loop;
end $$;
revoke all on function public.process_recurring_payments() from public, anon, authenticated, service_role;

create view public.v_recurring_payments with (security_invoker=true) as
select p.*,a.name as account_name,c.name as category_name,
  r.due_date as last_run,r.result,r.amount as last_amount,r.currency as last_currency
from public.recurring_payments p
join public.accounts a on a.id=p.account_id and a.user_id=p.user_id
join public.categories c on c.id=p.category_id and c.user_id=p.user_id
left join lateral (select * from public.recurring_payment_runs x
  where x.payment_id=p.id order by x.due_date desc limit 1) r on true;
revoke all on public.v_recurring_payments from public,anon;
grant select on public.v_recurring_payments to authenticated;

-- Первая обработка в 00:05 Бангкока. Ежечасная проверка на случай простоя.
select cron.schedule('budget-recurring-65','5 * * * *','select public.process_recurring_payments();');
commit;
select jobid,jobname,schedule,active from cron.job where jobname='budget-recurring-65';
-- Остановка без удаления истории (выполнять отдельно только при откате):
-- select cron.unschedule('budget-recurring-65');
