create table if not exists public.expenses (
  id uuid primary key,
  user_id uuid not null references auth.users (id) on delete cascade,
  name text not null check (char_length(name) between 1 and 60),
  amount numeric(12, 2) not null check (amount >= 0),
  due_date date not null,
  status text not null check (status in ('pending', 'paid')),
  created_at timestamptz not null default now()
);

create table if not exists public.purchases (
  id uuid primary key,
  user_id uuid not null references auth.users (id) on delete cascade,
  name text not null check (char_length(name) between 1 and 60),
  amount numeric(12, 2) not null check (amount > 0),
  purchase_date date not null,
  created_at timestamptz not null default now()
);

alter table public.expenses enable row level security;
alter table public.purchases enable row level security;

drop policy if exists "Users manage their own expenses" on public.expenses;
create policy "Users manage their own expenses"
  on public.expenses
  for all
  to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

drop policy if exists "Users manage their own purchases" on public.purchases;
create policy "Users manage their own purchases"
  on public.purchases
  for all
  to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

grant select, insert, update, delete on public.expenses to authenticated;
grant select, insert, update, delete on public.purchases to authenticated;
