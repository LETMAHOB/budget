begin;

alter table public.recurring_payments
  add column apartment_id uuid,
  add constraint recurring_apartment_owner
    foreign key (user_id, apartment_id)
    references public.apartments(user_id, id);

grant insert(apartment_id), update(apartment_id)
  on public.recurring_payments to authenticated;

create or replace view public.v_recurring_payments
with (security_invoker = true) as
select p.id, p.user_id, p.name, p.amount, p.account_id,
       p.category_id, p.currency, p.frequency, p.first_date,
       p.last_date, p.status, p.next_due, p.created_at,
       a.name as account_name, c.name as category_name,
       r.due_date as last_run, r.result,
       r.amount as last_amount, r.currency as last_currency,
       p.apartment_id
from public.recurring_payments p
join public.accounts a
  on a.id = p.account_id and a.user_id = p.user_id
join public.categories c
  on c.id = p.category_id and c.user_id = p.user_id
left join lateral (
  select * from public.recurring_payment_runs x
  where x.payment_id = p.id
  order by x.due_date desc limit 1
) r on true;

do $migration$
declare
  src text := pg_get_functiondef(
    'public.process_recurring_payments()'::regprocedure
  );
  cols text := 'category_id,amount,currency,comment)';
  vals text := 'p.category_id,p.amount,p.currency,p.name);';
begin
  if strpos(src, cols) = 0 or strpos(src, vals) = 0 then
    raise exception 'Функция отличается от версии 6.5. Миграция отменена';
  end if;
  src := replace(src, cols,
    'category_id,amount,currency,comment,apartment_id)');
  src := replace(src, vals,
    'p.category_id,p.amount,p.currency,p.name,p.apartment_id);');
  execute src;
end $migration$;

notify pgrst, 'reload schema';
commit;

select
  exists (select 1 from information_schema.columns
    where table_schema='public' and table_name='recurring_payments'
      and column_name='apartment_id') as table_ok,
  exists (select 1 from information_schema.columns
    where table_schema='public' and table_name='v_recurring_payments'
      and column_name='apartment_id') as view_ok,
  strpos(pg_get_functiondef('public.process_recurring_payments()'::regprocedure),
    'p.apartment_id') > 0 as function_ok;
