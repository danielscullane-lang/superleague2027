-- UCAN with UCLAN Super League Predictions Table 2027
-- Supabase schema. Run once in the Supabase SQL editor, then run seed_fixtures.sql.
--
-- Security model:
--   * Every table has row-level security switched on with NO policies, so the
--     public (anon) key cannot read or write any table directly.
--   * The web page only calls the functions below (SECURITY DEFINER). Each one
--     checks a session token, so a player can only ever see their own
--     predictions plus the league table.

create extension if not exists pgcrypto;

-- ---------------------------------------------------------------- tables

create table if not exists players (
  id            bigint generated always as identity primary key,
  name          text not null unique,
  pin_hash      text not null,
  team_name     text unique,
  is_admin      boolean not null default false,
  failed_logins int not null default 0,
  locked_until  timestamptz,
  created_at    timestamptz not null default now()
);

create table if not exists sessions (
  token      uuid primary key default gen_random_uuid(),
  player_id  bigint not null references players(id) on delete cascade,
  expires_at timestamptz not null default now() + interval '30 days'
);

create table if not exists fixtures (
  id             bigint generated always as identity primary key,
  match_id       text unique,            -- superleague.co.uk match id
  round          int not null,
  kickoff        timestamptz not null,   -- predictions lock at this time
  time_confirmed boolean not null default true,
  home_team      text not null,
  away_team      text not null,
  venue          text,
  home_score     int check (home_score >= 0),
  away_score     int check (away_score >= 0)
);

create table if not exists predictions (
  player_id  bigint not null references players(id) on delete cascade,
  fixture_id bigint not null references fixtures(id) on delete cascade,
  home_score int not null check (home_score >= 0),
  away_score int not null check (away_score >= 0),
  updated_at timestamptz not null default now(),
  primary key (player_id, fixture_id),
  constraint no_draws check (home_score <> away_score)
);

-- Admin-only reopening of a locked round, for everyone or one player.
create table if not exists round_reopens (
  id           bigint generated always as identity primary key,
  round        int not null,
  player_id    bigint references players(id) on delete cascade,  -- null = everyone
  reopen_until timestamptz not null,
  reason       text not null,
  created_by   bigint references players(id) on delete set null,
  created_at   timestamptz not null default now()
);

-- Every admin action is written here and everyone can read it.
create table if not exists change_log (
  id        bigint generated always as identity primary key,
  at        timestamptz not null default now(),
  admin_id  bigint references players(id) on delete set null,
  action    text not null,
  round     int,
  details   text not null
);

alter table players     enable row level security;
alter table sessions    enable row level security;
alter table fixtures    enable row level security;
alter table predictions enable row level security;
alter table round_reopens enable row level security;
alter table change_log  enable row level security;

revoke all on players, sessions, fixtures, predictions, round_reopens, change_log from anon, authenticated;

-- ---------------------------------------------------------------- scoring

-- Points for one prediction against one result (positive only, max 8).
--   correct winner                                   3
--   + predicted margin within 6 of actual margin     2
--   + exact score                                    3
--   exact reversed scoreline (so wrong winner)       2
--   anything else                                    0
create or replace function score_prediction(ph int, pa int, ah int, aa int)
returns table (points int, winner int, margin int, exact int, reversed int)
language sql immutable as $$
  select
    case
      when sign(ph - pa) = sign(ah - aa) then
        3
        + case when abs(abs(ph - pa) - abs(ah - aa)) <= 6 then 2 else 0 end
        + case when ph = ah and pa = aa then 3 else 0 end
      when ph = aa and pa = ah then 2
      else 0
    end,
    case when sign(ph - pa) = sign(ah - aa) then 1 else 0 end,
    case when sign(ph - pa) = sign(ah - aa)
              and abs(abs(ph - pa) - abs(ah - aa)) <= 6 then 1 else 0 end,
    case when ph = ah and pa = aa then 1 else 0 end,
    case when sign(ph - pa) <> sign(ah - aa) and ph = aa and pa = ah then 1 else 0 end
$$;

-- ---------------------------------------------------------------- helpers

create or replace function _player_from_token(p_token uuid)
returns players language plpgsql security definer set search_path = public, extensions as $$
declare p players;
begin
  select pl.* into p
    from sessions s join players pl on pl.id = s.player_id
   where s.token = p_token and s.expires_at > now();
  if p.id is null then
    raise exception 'Session expired, please log in again';
  end if;
  return p;
end $$;

create or replace function _require_admin(p_token uuid)
returns players language plpgsql security definer set search_path = public, extensions as $$
declare p players;
begin
  p := _player_from_token(p_token);
  if not p.is_admin then raise exception 'Admin only'; end if;
  return p;
end $$;

-- ---------------------------------------------------------------- locks
-- Each round locks at 17:00 UK time on the Thursday of the week (Monday to
-- Sunday) of its first game. A game also locks at its own kick-off if that
-- is earlier. Only an admin can reopen a round, and that is logged.

create or replace function round_lock_at(p_round int)
returns timestamptz language sql stable security definer set search_path = public, extensions as $$
  select ((date_trunc('week', min(kickoff at time zone 'Europe/London'))::date + 3)
          + time '17:00') at time zone 'Europe/London'
    from fixtures where round = p_round;
$$;

create or replace function _reopened_until(p_round int, p_player_id bigint)
returns timestamptz language sql stable security definer set search_path = public, extensions as $$
  select max(reopen_until) from round_reopens
   where round = p_round and (player_id is null or player_id = p_player_id)
     and reopen_until > now();
$$;

create or replace function _fixture_locked(f fixtures, p_player_id bigint)
returns boolean language sql stable security definer set search_path = public, extensions as $$
  select now() >= f.kickoff
      or (now() >= round_lock_at(f.round) and _reopened_until(f.round, p_player_id) is null);
$$;

create or replace function _log(p_admin bigint, p_action text, p_round int, p_details text)
returns void language sql security definer set search_path = public, extensions as $$
  insert into change_log (admin_id, action, round, details) values (p_admin, p_action, p_round, p_details);
$$;

-- ---------------------------------------------------------------- login

-- Returns {"token": ...} or {"error": ...}. Five wrong PINs locks the
-- account for 15 minutes, which stops anyone working through all 10,000 PINs.
-- (Errors are returned rather than raised so the failed-attempt count is kept.)
create or replace function login(p_name text, p_pin text)
returns json language plpgsql security definer set search_path = public, extensions as $$
declare p players; t uuid;
begin
  select * into p from players where lower(name) = lower(trim(p_name));
  if p.id is null then
    return json_build_object('error', 'Name or PIN not recognised');
  end if;
  if p.locked_until is not null and p.locked_until > now() then
    return json_build_object('error', 'Too many attempts. Try again after ' ||
      to_char(p.locked_until at time zone 'Europe/London', 'HH24:MI'));
  end if;
  if p.pin_hash <> crypt(coalesce(p_pin, ''), p.pin_hash) then
    update players
       set failed_logins = failed_logins + 1,
           locked_until = case when failed_logins + 1 >= 5
                               then now() + interval '15 minutes' end
     where id = p.id;
    return json_build_object('error', 'Name or PIN not recognised');
  end if;
  update players set failed_logins = 0, locked_until = null where id = p.id;
  delete from sessions where expires_at < now();
  insert into sessions (player_id) values (p.id) returning token into t;
  return json_build_object('token', t);
end $$;

create or replace function logout(p_token uuid)
returns void language sql security definer set search_path = public, extensions as $$
  delete from sessions where token = p_token;
$$;

create or replace function get_me(p_token uuid)
returns json language plpgsql security definer set search_path = public, extensions as $$
declare p players; first_kickoff timestamptz;
begin
  p := _player_from_token(p_token);
  select min(kickoff) into first_kickoff from fixtures;
  return json_build_object(
    'name', p.name,
    'team_name', p.team_name,
    'is_admin', p.is_admin,
    'team_name_open', p.team_name is null and (first_kickoff is null or now() < first_kickoff)
  );
end $$;

-- Team name: chosen once, before the first kick-off of round 1, then fixed.
create or replace function set_team_name(p_token uuid, p_team_name text)
returns void language plpgsql security definer set search_path = public, extensions as $$
declare p players; first_kickoff timestamptz;
begin
  p := _player_from_token(p_token);
  if p.team_name is not null then raise exception 'Team name is already set'; end if;
  select min(kickoff) into first_kickoff from fixtures;
  if first_kickoff is not null and now() >= first_kickoff then
    raise exception 'Team names closed at the first kick-off';
  end if;
  if length(trim(p_team_name)) not between 2 and 40 then
    raise exception 'Team name must be 2 to 40 characters';
  end if;
  update players set team_name = trim(p_team_name) where id = p.id;
exception when unique_violation then
  raise exception 'That team name is taken';
end $$;

-- ---------------------------------------------------------------- predictions

-- All fixtures, with the caller's own prediction and points only.
create or replace function get_my_fixtures(p_token uuid)
returns json language plpgsql security definer set search_path = public, extensions as $$
declare p players;
begin
  p := _player_from_token(p_token);
  return coalesce((
    select json_agg(row_to_json(x) order by x.kickoff, x.id) from (
      select f.id, f.round, f.kickoff, f.time_confirmed, f.home_team, f.away_team,
             f.venue, f.home_score, f.away_score,
             _fixture_locked(f, p.id) as locked,
             now() >= f.kickoff as started,
             round_lock_at(f.round) as round_lock_at,
             _reopened_until(f.round, p.id) as reopened_until,
             f.home_team = 'TBC' or f.away_team = 'TBC' as teams_tbc,
             pr.home_score as pred_home, pr.away_score as pred_away,
             sc.points
        from fixtures f
        left join predictions pr on pr.fixture_id = f.id and pr.player_id = p.id
        left join lateral score_prediction(pr.home_score, pr.away_score,
                                           f.home_score, f.away_score) sc
               on f.home_score is not null and pr.player_id is not null
    ) x), '[]'::json);
end $$;

create or replace function save_prediction(p_token uuid, p_fixture_id bigint,
                                           p_home int, p_away int)
returns void language plpgsql security definer set search_path = public, extensions as $$
declare p players; f fixtures;
begin
  p := _player_from_token(p_token);
  select * into f from fixtures where id = p_fixture_id;
  if f.id is null then raise exception 'Unknown fixture'; end if;
  if now() >= f.kickoff then raise exception 'Predictions closed at kick-off'; end if;
  if _fixture_locked(f, p.id) then
    raise exception 'This round locked at 17:00 on Thursday. Only the admin can reopen it';
  end if;
  if f.home_team = 'TBC' or f.away_team = 'TBC' then
    raise exception 'The teams for this game are not confirmed yet';
  end if;
  if p_home is null or p_away is null or p_home < 0 or p_away < 0 or p_home > 150 or p_away > 150 then
    raise exception 'Enter both scores';
  end if;
  if p_home = p_away then raise exception 'No draws: pick a winner (golden point)'; end if;
  insert into predictions (player_id, fixture_id, home_score, away_score)
  values (p.id, f.id, p_home, p_away)
  on conflict (player_id, fixture_id)
  do update set home_score = excluded.home_score, away_score = excluded.away_score,
                updated_at = now();
end $$;

-- ---------------------------------------------------------------- table

create or replace function get_table(p_token uuid)
returns json language plpgsql security definer set search_path = public, extensions as $$
begin
  perform _player_from_token(p_token);
  return coalesce((
    select json_agg(row_to_json(t) order by t.position, t.team_name) from (
      select rank() over (order by s.total desc, s.scores desc, s.winners desc) as position,
             s.*
        from (
          select coalesce(pl.team_name, pl.name) as team_name,
                 coalesce(sum(sc.winner), 0)   as winners,
                 coalesce(sum(sc.margin), 0)   as margins,
                 coalesce(sum(sc.exact), 0)    as scores,
                 coalesce(sum(sc.reversed), 0) as reversed,
                 coalesce(sum(sc.points), 0)   as total
            from players pl
            left join predictions pr on pr.player_id = pl.id
            left join fixtures f on f.id = pr.fixture_id and f.home_score is not null
            left join lateral score_prediction(pr.home_score, pr.away_score,
                                               f.home_score, f.away_score) sc
                   on f.id is not null
           group by pl.id
        ) s
    ) t), '[]'::json);
end $$;

-- ---------------------------------------------------------------- admin

create or replace function admin_set_result(p_token uuid, p_fixture_id bigint,
                                            p_home int, p_away int)
returns void language plpgsql security definer set search_path = public, extensions as $$
declare a players; f fixtures;
begin
  a := _require_admin(p_token);
  if (p_home is null) <> (p_away is null) then raise exception 'Enter both scores'; end if;
  if p_home is not null and p_home = p_away then raise exception 'No draws in Super League'; end if;
  select * into f from fixtures where id = p_fixture_id;
  if f.id is null then raise exception 'Unknown fixture'; end if;
  if f.home_score is not distinct from p_home and f.away_score is not distinct from p_away then return; end if;
  update fixtures set home_score = p_home, away_score = p_away where id = p_fixture_id;
  perform _log(a.id, case when p_home is null then 'Result cleared'
                          when f.home_score is null then 'Result entered' else 'Result changed' end,
               f.round, f.home_team || ' v ' || f.away_team ||
               coalesce(' (was ' || f.home_score || '-' || f.away_score || ')', '') ||
               coalesce(': ' || p_home || '-' || p_away, ''));
end $$;

create or replace function admin_set_kickoff(p_token uuid, p_fixture_id bigint,
                                             p_kickoff timestamptz)
returns void language plpgsql security definer set search_path = public, extensions as $$
declare a players; f fixtures;
begin
  a := _require_admin(p_token);
  select * into f from fixtures where id = p_fixture_id;
  if f.id is null then raise exception 'Unknown fixture'; end if;
  update fixtures set kickoff = p_kickoff, time_confirmed = true where id = p_fixture_id;
  perform _log(a.id, 'Kick-off changed', f.round, f.home_team || ' v ' || f.away_team || ': ' ||
               to_char(f.kickoff at time zone 'Europe/London', 'Dy DD Mon HH24:MI') || ' to ' ||
               to_char(p_kickoff at time zone 'Europe/London', 'Dy DD Mon HH24:MI'));
end $$;

-- Play-off games start as TBC v TBC; the admin fills in the teams.
create or replace function admin_set_teams(p_token uuid, p_fixture_id bigint,
                                           p_home text, p_away text)
returns void language plpgsql security definer set search_path = public, extensions as $$
declare a players; f fixtures;
begin
  a := _require_admin(p_token);
  select * into f from fixtures where id = p_fixture_id;
  if f.id is null then raise exception 'Unknown fixture'; end if;
  if trim(coalesce(p_home, '')) = '' or trim(coalesce(p_away, '')) = '' or trim(p_home) = trim(p_away) then
    raise exception 'Pick two different teams';
  end if;
  update fixtures set home_team = trim(p_home), away_team = trim(p_away) where id = p_fixture_id;
  perform _log(a.id, 'Teams set', f.round, f.home_team || ' v ' || f.away_team || ' is now ' ||
               trim(p_home) || ' v ' || trim(p_away));
end $$;

-- Reopen a locked round for a set number of hours, for everyone or one
-- player. Games that have already kicked off stay locked. A reason is required.
create or replace function admin_reopen_round(p_token uuid, p_round int, p_player_name text,
                                              p_hours int, p_reason text)
returns void language plpgsql security definer set search_path = public, extensions as $$
declare a players; who players;
begin
  a := _require_admin(p_token);
  if round_lock_at(p_round) is null then raise exception 'Unknown round'; end if;
  if length(trim(coalesce(p_reason, ''))) < 5 then raise exception 'Give a reason (it goes in the change log)'; end if;
  if p_hours is null or p_hours not between 1 and 72 then raise exception 'Reopen for 1 to 72 hours'; end if;
  if nullif(trim(coalesce(p_player_name, '')), '') is not null then
    select * into who from players where lower(name) = lower(trim(p_player_name));
    if who.id is null then raise exception 'No player called %', p_player_name; end if;
  end if;
  insert into round_reopens (round, player_id, reopen_until, reason, created_by)
  values (p_round, who.id, now() + make_interval(hours => p_hours), trim(p_reason), a.id);
  perform _log(a.id, 'Round reopened', p_round,
               'For ' || coalesce(who.name, 'everyone') || ', ' || p_hours || ' hour' ||
               case when p_hours = 1 then '' else 's' end || '. Reason: ' || trim(p_reason));
end $$;

create or replace function admin_close_round(p_token uuid, p_round int)
returns void language plpgsql security definer set search_path = public, extensions as $$
declare a players; n int;
begin
  a := _require_admin(p_token);
  update round_reopens set reopen_until = now() where round = p_round and reopen_until > now();
  get diagnostics n = row_count;
  if n > 0 then perform _log(a.id, 'Round closed again', p_round, 'Reopening ended early'); end if;
end $$;

-- The change log is visible to every player.
create or replace function get_change_log(p_token uuid)
returns json language plpgsql security definer set search_path = public, extensions as $$
begin
  perform _player_from_token(p_token);
  return coalesce((select json_agg(json_build_object(
            'at', c.at, 'admin', coalesce(pl.name, 'Admin'), 'action', c.action,
            'round', c.round, 'details', c.details) order by c.at desc)
          from change_log c left join players pl on pl.id = c.admin_id), '[]'::json);
end $$;

create or replace function admin_list_players(p_token uuid)
returns json language plpgsql security definer set search_path = public, extensions as $$
begin
  perform _require_admin(p_token);
  return coalesce((select json_agg(json_build_object(
            'id', id, 'name', name, 'team_name', team_name, 'is_admin', is_admin)
            order by name) from players), '[]'::json);
end $$;

-- Adds a player, or resets an existing player's PIN.
create or replace function admin_upsert_player(p_token uuid, p_name text, p_pin text)
returns void language plpgsql security definer set search_path = public, extensions as $$
declare a players; existed boolean;
begin
  if p_pin !~ '^[0-9]{4}$' then raise exception 'PIN must be 4 digits'; end if;
  a := _require_admin(p_token);
  existed := exists (select 1 from players where name = trim(p_name));
  insert into players (name, pin_hash) values (trim(p_name), crypt(p_pin, gen_salt('bf')))
  on conflict (name) do update
     set pin_hash = excluded.pin_hash, failed_logins = 0, locked_until = null;
  perform _log(a.id, case when existed then 'PIN reset' else 'Player added' end, null, trim(p_name));
end $$;

-- Deletes a player for good: their login, predictions and table row.
-- The admin cannot delete themselves. Logged in the change log.
create or replace function admin_delete_player(p_token uuid, p_player_id bigint)
returns void language plpgsql security definer set search_path = public, extensions as $$
declare a players; v players;
begin
  a := _require_admin(p_token);
  select * into v from players where id = p_player_id;
  if v.id is null then raise exception 'Unknown player'; end if;
  if v.id = a.id then raise exception 'You cannot delete yourself'; end if;
  if v.is_admin and (select count(*) from players where is_admin) <= 1 then
    raise exception 'You cannot delete the last admin';
  end if;
  delete from players where id = v.id;
  perform _log(a.id, 'Player deleted', null,
               v.name || coalesce(' (' || v.team_name || ')', '') || ', with all their predictions');
end $$;

-- ---------------------------------------------------------------- grants

revoke execute on all functions in schema public from public, anon, authenticated;
grant execute on function
  login(text, text), logout(uuid), get_me(uuid), set_team_name(uuid, text),
  get_my_fixtures(uuid), save_prediction(uuid, bigint, int, int), get_table(uuid),
  admin_set_result(uuid, bigint, int, int), admin_set_kickoff(uuid, bigint, timestamptz),
  admin_list_players(uuid), admin_upsert_player(uuid, text, text),
  admin_set_teams(uuid, bigint, text, text), admin_reopen_round(uuid, int, text, int, text),
  admin_close_round(uuid, int), get_change_log(uuid), admin_delete_player(uuid, bigint)
to anon;

-- ---------------------------------------------------------------- first admin
-- The first person to open the site sets themselves up as admin
-- (see supabase/first_admin.sql, which also needs running).
