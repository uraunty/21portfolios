-- The client portal's store, in one file. Paste the whole thing into
-- Supabase, SQL Editor, and run it once against a new project.
--
-- One row per client, one row per version of the site's copy. This replaced a
-- single JSON blob in Vercel Global Config, where every change rewrote the
-- whole client list and two tabs could overwrite each other.

create table public.projects (
  id          uuid primary key default gen_random_uuid(),

  -- Codes are read down the phone and typed back in, so they are matched
  -- without case or spacing. code_key is that normalised form and is what
  -- lookups use; code is what was actually written, for showing.
  code_key    text not null unique,
  code        text not null,

  client      text not null default 'Client',
  project     text not null default 'Website',
  email       text not null default '',
  fee         integer not null default 0 check (fee >= 0),

  starts_on   text not null default '',
  launch_by   text not null default '',
  stage       text not null default 'waiting'
              check (stage in ('waiting','design','build','review','ready','live')),
  note        text not null default '',
  updated     text not null default '',

  -- When each portal step was sent. Written by the portal itself.
  steps       jsonb not null default '{}'::jsonb,
  -- A form started and not yet sent, so it can be finished on another device.
  draft       jsonb not null default '{}'::jsonb,
  -- Every receipt issued against this project.
  receipts    jsonb not null default '[]'::jsonb,

  -- Their maintenance plan, as Stripe last reported it. Written only by the
  -- Stripe webhook and the portal's return from checkout, never by the admin
  -- page's save, so a stale admin tab cannot roll a subscription back.
  maintenance jsonb not null default '{}'::jsonb,
  -- Which subscription the "your plan has started" email has gone out for.
  -- The browser coming back from Stripe and Stripe's own webhook land at the
  -- same moment; whichever changes this first sends, and the other does not.
  billing_mailed text not null default '',

  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

-- The site's own copy: what is published, and what is being worked on.
create table public.site (
  which       text primary key check (which in ('live','draft')),
  data        jsonb not null default '{}'::jsonb,
  updated_at  timestamptz not null default now()
);

-- What was live before each publish, so a publish can be undone.
create table public.site_history (
  id          bigserial primary key,
  at          timestamptz not null default now(),
  note        text not null default '',
  data        jsonb not null
);

create index site_history_at on public.site_history (at desc);

-- Row level security on, with no policies at all. Everything here reaches the
-- database through the service role key, which bypasses RLS. Anything holding
-- only the publishable key, which is the key that can end up in a browser,
-- can read nothing and write nothing. Client codes, fees and signatures are
-- not public information and there is no case where they should be reachable
-- from the front end.
alter table public.projects     enable row level security;
alter table public.site         enable row level security;
alter table public.site_history enable row level security;

-- updated_at should mean what it says without every caller remembering.
--
-- Invoker rights, deliberately. As SECURITY DEFINER this would also be
-- reachable as /rest/v1/rpc/touch_updated_at by anyone holding the
-- publishable key, which is a door with nothing behind it and no reason to
-- exist. It only ever runs as a trigger, where the write it is attached to
-- has already been authorised.
create or replace function public.touch_updated_at()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

revoke all on function public.touch_updated_at() from public, anon, authenticated;

create trigger projects_touch before update on public.projects
  for each row execute function public.touch_updated_at();
create trigger site_touch before update on public.site
  for each row execute function public.touch_updated_at();
