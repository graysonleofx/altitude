create table public.provider_response_cache (
  cache_key text primary key check (cache_key ~ '^[a-f0-9]{64}$'),
  provider text not null,
  endpoint text not null,
  payload jsonb not null,
  expires_at timestamptz not null,
  created_at timestamptz not null default now()
);

create index provider_response_cache_expiry_idx on public.provider_response_cache (expires_at);
alter table public.provider_response_cache enable row level security;
revoke all on public.provider_response_cache from public, anon, authenticated;

create table public.flight_searches (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  origin_iata text not null check (origin_iata ~ '^[A-Z0-9]{3}$'),
  destination_iata text not null check (destination_iata ~ '^[A-Z0-9]{3}$'),
  departure_date date not null,
  return_date date,
  passenger_count integer not null check (passenger_count between 1 and 9),
  cabin_class text not null check (cabin_class in ('Economy', 'Premium Economy', 'Business', 'First Class')),
  source text not null check (source in ('airlabs', 'inventory')),
  result_count integer not null default 0 check (result_count >= 0),
  status text not null default 'completed'
    check (status in ('pending', 'completed', 'failed')),
  error_code text,
  created_at timestamptz not null default now(),
  check (origin_iata <> destination_iata),
  check (return_date is null or return_date >= departure_date)
);

create index flight_searches_user_created_idx on public.flight_searches (user_id, created_at desc);
create index flight_searches_route_date_idx on public.flight_searches (origin_iata, destination_iata, departure_date);
alter table public.flight_searches enable row level security;

create policy "Customers and admins can view flight searches"
  on public.flight_searches for select to authenticated
  using (user_id = (select auth.uid()) or (select public.is_admin()));
create policy "Customers can record their own flight searches"
  on public.flight_searches for insert to authenticated
  with check (
    user_id = (select auth.uid())
    and source = 'airlabs'
    and status = 'completed'
    and error_code is null
  );
revoke all on public.flight_searches from public, anon;
grant select, insert on public.flight_searches to authenticated;

create table public.flight_offers (
  id uuid primary key default gen_random_uuid(),
  search_id uuid not null references public.flight_searches (id) on delete cascade,
  provider text not null,
  provider_offer_id text not null,
  currency text not null check (currency ~ '^[A-Z]{3}$'),
  total_amount numeric(12, 2) not null check (total_amount >= 0),
  fare_rules jsonb,
  seats_available integer check (seats_available is null or seats_available >= 0),
  expires_at timestamptz not null,
  verified_at timestamptz not null,
  created_at timestamptz not null default now(),
  unique (provider, provider_offer_id)
);

create index flight_offers_search_expiry_idx on public.flight_offers (search_id, expires_at);
alter table public.flight_offers enable row level security;
create policy "Customers and admins can view their flight offers"
  on public.flight_offers for select to authenticated
  using (
    exists (
      select 1 from public.flight_searches s
      where s.id = search_id
        and (s.user_id = (select auth.uid()) or (select public.is_admin()))
    )
  );
revoke all on public.flight_offers from public, anon;
grant select on public.flight_offers to authenticated;

create or replace function public.get_admin_dashboard_stats()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not public.is_admin() then
    raise exception 'Administrator access required.' using errcode = '42501';
  end if;

  return jsonb_build_object(
    'total_bookings', (select count(*) from public.bookings),
    'confirmed_bookings', (select count(*) from public.bookings where status = 'confirmed'),
    'pending_payments', (select count(*) from public.payments where status = 'pending'),
    'failed_payments', (select count(*) from public.payments where status = 'failed'),
    'revenue_by_currency', (
      select coalesce(jsonb_object_agg(currency, total), '{}'::jsonb)
      from (
        select currency, sum(amount) as total
        from public.payments
        where status = 'succeeded'
        group by currency
      ) totals
    ),
    'customers', (select count(distinct user_id) from public.bookings)
  );
end;
$$;

revoke all on function public.get_admin_dashboard_stats() from public;
grant execute on function public.get_admin_dashboard_stats() to authenticated;

create table public.flight_tracking (
  id uuid primary key default gen_random_uuid(),
  provider text not null,
  provider_flight_id text not null,
  flight_date date not null,
  airline text,
  airline_iata text,
  departure_iata text,
  arrival_iata text,
  status text,
  scheduled_departure timestamptz,
  estimated_departure timestamptz,
  actual_departure timestamptz,
  scheduled_arrival timestamptz,
  estimated_arrival timestamptz,
  actual_arrival timestamptz,
  departure_delay_minutes integer,
  arrival_delay_minutes integer,
  departure_terminal text,
  departure_gate text,
  arrival_terminal text,
  arrival_gate text,
  baggage_carousel text,
  reported_at timestamptz not null,
  created_at timestamptz not null default now(),
  unique (provider, provider_flight_id, flight_date)
);

create index flight_tracking_date_status_idx on public.flight_tracking (flight_date, status, reported_at desc);
alter table public.flight_tracking enable row level security;
create policy "Authenticated users can view flight tracking data"
  on public.flight_tracking for select to authenticated using (true);
revoke all on public.flight_tracking from public, anon;
grant select on public.flight_tracking to authenticated;

create view public.payment_transactions with (security_invoker = true) as
select
  id,
  booking_id,
  provider,
  provider_payment_id,
  status,
  currency,
  amount,
  paid_at,
  created_at
from public.payments;
revoke all on public.payment_transactions from public, anon;
grant select on public.payment_transactions to authenticated;
