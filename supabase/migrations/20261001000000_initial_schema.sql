create extension if not exists pgcrypto;

create type public.booking_status as enum (
  'pending', 'confirmed', 'cancelled', 'completed', 'failed'
);
create type public.payment_status as enum (
  'pending', 'succeeded', 'failed', 'cancelled', 'refunded', 'partially_refunded'
);
create type public.refund_status as enum (
  'requested', 'processing', 'succeeded', 'failed', 'rejected'
);

create table public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  first_name text,
  last_name text,
  phone text,
  nationality text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.airports (
  iata_code text primary key check (iata_code ~ '^[A-Z0-9]{3}$'),
  icao_code text,
  name text not null,
  city text not null,
  country text not null,
  timezone text,
  created_at timestamptz not null default now()
);

create table public.airlines (
  iata_code text primary key check (iata_code ~ '^[A-Z0-9]{2,3}$'),
  icao_code text,
  name text not null,
  logo_url text,
  created_at timestamptz not null default now()
);

create table public.flights (
  id uuid primary key default gen_random_uuid(),
  provider text not null,
  provider_flight_id text not null,
  airline_iata text references public.airlines (iata_code),
  flight_number text not null,
  origin_iata text not null references public.airports (iata_code),
  destination_iata text not null references public.airports (iata_code),
  departure_at timestamptz not null,
  arrival_at timestamptz not null,
  cabin_class text,
  stops integer check (stops is null or stops >= 0),
  baggage_allowance text,
  currency text check (currency is null or currency ~ '^[A-Z]{3}$'),
  total_amount numeric(12, 2) check (total_amount is null or total_amount >= 0),
  seats_available integer check (seats_available is null or seats_available >= 0),
  inventory_expires_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (provider, provider_flight_id),
  check (arrival_at > departure_at)
);

create table public.bookings (
  id uuid primary key default gen_random_uuid(),
  booking_reference text unique,
  user_id uuid not null references auth.users (id) on delete restrict,
  flight_id uuid references public.flights (id) on delete restrict,
  origin_iata text references public.airports (iata_code),
  destination_iata text references public.airports (iata_code),
  departure_date date,
  status public.booking_status not null default 'pending',
  payment_status public.payment_status not null default 'pending',
  currency text check (currency is null or currency ~ '^[A-Z]{3}$'),
  total_amount numeric(12, 2) check (total_amount is null or total_amount >= 0),
  provider text,
  provider_booking_id text,
  reservation_idempotency_key text unique,
  cancellation_requested_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.passengers (
  id uuid primary key default gen_random_uuid(),
  booking_id uuid not null references public.bookings (id) on delete cascade,
  first_name text not null,
  last_name text not null,
  date_of_birth date,
  email text not null,
  phone text,
  nationality text,
  travel_document_type text,
  travel_document_number_encrypted bytea,
  travel_document_expiry date,
  created_at timestamptz not null default now(),
  unique (id, booking_id)
);

create table public.payments (
  id uuid primary key default gen_random_uuid(),
  booking_id uuid not null references public.bookings (id) on delete restrict,
  provider text not null,
  provider_payment_id text,
  provider_event_id text unique,
  idempotency_key text not null unique,
  status public.payment_status not null default 'pending',
  currency text not null check (currency ~ '^[A-Z]{3}$'),
  amount numeric(12, 2) not null check (amount >= 0),
  paid_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, booking_id)
);

create table public.tickets (
  id uuid primary key default gen_random_uuid(),
  booking_id uuid not null references public.bookings (id) on delete restrict,
  passenger_id uuid not null,
  ticket_number text unique,
  verification_token_hash text not null unique,
  seat_number text,
  issued_at timestamptz not null,
  created_at timestamptz not null default now(),
  foreign key (passenger_id, booking_id)
    references public.passengers (id, booking_id) on delete restrict
);

create table public.flight_status_updates (
  id uuid primary key default gen_random_uuid(),
  flight_id uuid references public.flights (id) on delete set null,
  provider text not null,
  provider_flight_id text not null,
  flight_date date not null,
  status text not null,
  scheduled_departure timestamptz,
  estimated_departure timestamptz,
  actual_departure timestamptz,
  scheduled_arrival timestamptz,
  estimated_arrival timestamptz,
  actual_arrival timestamptz,
  departure_terminal text,
  departure_gate text,
  arrival_terminal text,
  arrival_gate text,
  baggage_carousel text,
  reported_at timestamptz not null,
  created_at timestamptz not null default now()
);

create table public.refunds (
  id uuid primary key default gen_random_uuid(),
  payment_id uuid not null,
  booking_id uuid not null references public.bookings (id) on delete restrict,
  requested_by uuid not null references auth.users (id) on delete restrict,
  status public.refund_status not null default 'requested',
  currency text not null check (currency ~ '^[A-Z]{3}$'),
  amount numeric(12, 2) not null check (amount > 0),
  provider_refund_id text,
  reason text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  foreign key (payment_id, booking_id)
    references public.payments (id, booking_id) on delete restrict
);

create table public.notifications (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  booking_id uuid references public.bookings (id) on delete set null,
  type text not null,
  subject text not null,
  delivery_status text not null default 'pending'
    check (delivery_status in ('pending', 'sent', 'failed')),
  sent_at timestamptz,
  created_at timestamptz not null default now()
);

create table public.admin_users (
  user_id uuid primary key references auth.users (id) on delete cascade,
  role text not null check (role in ('admin', 'support', 'finance')),
  created_at timestamptz not null default now()
);

create table public.audit_logs (
  id uuid primary key default gen_random_uuid(),
  actor_id uuid references auth.users (id) on delete set null,
  action text not null,
  entity_type text not null,
  entity_id uuid,
  details jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create index bookings_user_created_idx on public.bookings (user_id, created_at desc);
create index flights_route_departure_idx on public.flights (origin_iata, destination_iata, departure_at);
create index flight_status_updates_lookup_idx on public.flight_status_updates (provider_flight_id, flight_date, reported_at desc);
create index payments_booking_idx on public.payments (booking_id, created_at desc);
create index refunds_booking_idx on public.refunds (booking_id, created_at desc);
create index notifications_user_created_idx on public.notifications (user_id, created_at desc);

create or replace function public.is_admin()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.admin_users
    where user_id = (select auth.uid()) and role = 'admin'
  );
$$;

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
    'revenue', (select coalesce(sum(amount), 0) from public.payments where status = 'succeeded'),
    'customers', (select count(distinct user_id) from public.bookings)
  );
end;
$$;

revoke all on function public.get_admin_dashboard_stats() from public;
grant execute on function public.get_admin_dashboard_stats() to authenticated;

create or replace function public.create_profile_for_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.profiles (id)
  values (new.id)
  on conflict (id) do nothing;
  return new;
end;
$$;

create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.create_profile_for_user();

create or replace function public.set_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

create trigger profiles_set_updated_at
  before update on public.profiles
  for each row execute function public.set_updated_at();
create trigger flights_set_updated_at
  before update on public.flights
  for each row execute function public.set_updated_at();
create trigger bookings_set_updated_at
  before update on public.bookings
  for each row execute function public.set_updated_at();
create trigger payments_set_updated_at
  before update on public.payments
  for each row execute function public.set_updated_at();
create trigger refunds_set_updated_at
  before update on public.refunds
  for each row execute function public.set_updated_at();

alter table public.profiles enable row level security;
alter table public.airports enable row level security;
alter table public.airlines enable row level security;
alter table public.flights enable row level security;
alter table public.bookings enable row level security;
alter table public.passengers enable row level security;
alter table public.payments enable row level security;
alter table public.tickets enable row level security;
alter table public.flight_status_updates enable row level security;
alter table public.refunds enable row level security;
alter table public.notifications enable row level security;
alter table public.admin_users enable row level security;
alter table public.audit_logs enable row level security;

create policy "Users can read their own profile"
  on public.profiles for select to authenticated using ((select auth.uid()) = id or (select public.is_admin()));
create policy "Users can update their own profile"
  on public.profiles for update to authenticated using ((select auth.uid()) = id) with check ((select auth.uid()) = id);
create policy "Airports are readable"
  on public.airports for select to anon, authenticated using (true);
create policy "Airlines are readable"
  on public.airlines for select to anon, authenticated using (true);
create policy "Published flights are readable"
  on public.flights for select to anon, authenticated using (true);
create policy "Flight status is readable"
  on public.flight_status_updates for select to anon, authenticated using (true);

create policy "Users can read their own bookings"
  on public.bookings for select to authenticated using (user_id = (select auth.uid()) or (select public.is_admin()));
create policy "Users can request cancellation for their own bookings"
  on public.bookings for update to authenticated
  using (
    user_id = (select auth.uid())
    and status in ('pending', 'confirmed')
    and cancellation_requested_at is null
  )
  with check (
    user_id = (select auth.uid())
    and status in ('pending', 'confirmed')
    and cancellation_requested_at is not null
  );
revoke update on public.bookings from public, anon, authenticated;
grant update (cancellation_requested_at) on public.bookings to authenticated;
create policy "Users can read passengers on their bookings"
  on public.passengers for select to authenticated using (
    exists (select 1 from public.bookings b where b.id = booking_id and (b.user_id = (select auth.uid()) or (select public.is_admin())))
  );
create policy "Users can read their booking payments"
  on public.payments for select to authenticated using (
    exists (select 1 from public.bookings b where b.id = booking_id and (b.user_id = (select auth.uid()) or (select public.is_admin())))
  );
create policy "Users can read their issued tickets"
  on public.tickets for select to authenticated using (
    exists (select 1 from public.bookings b where b.id = booking_id and (b.user_id = (select auth.uid()) or (select public.is_admin())))
  );
create policy "Users can read their refund requests"
  on public.refunds for select to authenticated using (requested_by = (select auth.uid()) or (select public.is_admin()));
create policy "Users can request a refund"
  on public.refunds for insert to authenticated with check (
    requested_by = (select auth.uid())
    and status = 'requested'
    and exists (
      select 1 from public.bookings b
      join public.payments p on p.booking_id = b.id
      where b.id = public.refunds.booking_id
        and b.user_id = (select auth.uid())
        and p.id = public.refunds.payment_id
        and p.status = 'succeeded'
        and public.refunds.amount <= p.amount
        and public.refunds.currency = p.currency
    )
  );
create policy "Users can read their notifications"
  on public.notifications for select to authenticated using (user_id = (select auth.uid()) or (select public.is_admin()));
create policy "Users can read their own admin role"
  on public.admin_users for select to authenticated using (user_id = (select auth.uid()));

create policy "Admins can read audit logs"
  on public.audit_logs for select to authenticated using ((select public.is_admin()));
