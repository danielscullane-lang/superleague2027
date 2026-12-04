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

alter table players     enable row level security;
alter table sessions    enable row level security;
alter table fixtures    enable row level security;
alter table predictions enable row level security;

revoke all on players, sessions, fixtures, predictions from anon, authenticated;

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
             now() >= f.kickoff as locked,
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
begin
  perform _require_admin(p_token);
  if (p_home is null) <> (p_away is null) then raise exception 'Enter both scores'; end if;
  if p_home is not null and p_home = p_away then raise exception 'No draws in Super League'; end if;
  update fixtures set home_score = p_home, away_score = p_away where id = p_fixture_id;
end $$;

create or replace function admin_set_kickoff(p_token uuid, p_fixture_id bigint,
                                             p_kickoff timestamptz)
returns void language plpgsql security definer set search_path = public, extensions as $$
begin
  perform _require_admin(p_token);
  update fixtures set kickoff = p_kickoff, time_confirmed = true where id = p_fixture_id;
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
begin
  perform _require_admin(p_token);
  if p_pin !~ '^[0-9]{4}$' then raise exception 'PIN must be 4 digits'; end if;
  insert into players (name, pin_hash) values (trim(p_name), crypt(p_pin, gen_salt('bf')))
  on conflict (name) do update
     set pin_hash = excluded.pin_hash, failed_logins = 0, locked_until = null;
end $$;

-- ---------------------------------------------------------------- grants

revoke execute on all functions in schema public from public, anon, authenticated;
grant execute on function
  login(text, text), logout(uuid), get_me(uuid), set_team_name(uuid, text),
  get_my_fixtures(uuid), save_prediction(uuid, bigint, int, int), get_table(uuid),
  admin_set_result(uuid, bigint, int, int), admin_set_kickoff(uuid, bigint, timestamptz),
  admin_list_players(uuid), admin_upsert_player(uuid, text, text)
to anon;

-- ---------------------------------------------------------------- first admin
-- The first person to open the site sets themselves up as admin
-- (see supabase/first_admin.sql, which also needs running).
