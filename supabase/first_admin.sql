-- First-run admin set-up. Lets the first person to open the site choose their
-- name and PIN and become admin. Once an admin exists these do nothing.

create or replace function setup_needed()
returns boolean language sql security definer set search_path = public, extensions as $$
  select not exists (select 1 from players where is_admin);
$$;

create or replace function claim_admin(p_name text, p_pin text)
returns json language plpgsql security definer set search_path = public, extensions as $$
declare t uuid; pid bigint;
begin
  perform pg_advisory_xact_lock(42);
  if exists (select 1 from players where is_admin) then
    return json_build_object('error', 'An admin already exists. Please log in.');
  end if;
  if coalesce(p_pin, '') !~ '^[0-9]{4}$' then
    return json_build_object('error', 'PIN must be 4 digits');
  end if;
  if length(trim(coalesce(p_name, ''))) < 2 then
    return json_build_object('error', 'Enter your name');
  end if;
  insert into players (name, pin_hash, is_admin)
  values (trim(p_name), crypt(p_pin, gen_salt('bf')), true)
  on conflict (name) do update set pin_hash = excluded.pin_hash, is_admin = true
  returning id into pid;
  insert into sessions (player_id) values (pid) returning token into t;
  return json_build_object('token', t);
end $$;

revoke execute on function setup_needed(), claim_admin(text, text) from public;
grant execute on function setup_needed(), claim_admin(text, text) to anon;
