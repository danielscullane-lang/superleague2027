# UCAN with UCLAN Super League Predictions Table 2027

A private predictions game for a small group. Each player predicts the exact
score of every Super League game, predictions lock at kick-off, and points go
into a shared league table. Players only ever see their own predictions plus
the table.

## How it is built

* **Front end:** plain HTML, CSS and JavaScript (`index.html`, `app.js`,
  `style.css`). No build step. Hosted on GitHub Pages.
* **Back end:** a free Supabase project (Postgres). All tables are locked with
  row-level security and no policies. The page can only call the functions in
  `supabase/schema.sql`, which check the player's session, enforce kick-off
  locks, block draws and keep everyone's picks private.
* **Login:** name plus a personal 4-digit PIN, set by the admin. PINs are
  stored hashed. Five wrong PINs locks that name for 15 minutes.
* **Fixtures:** `data/superleague_fixtures_2027.csv` (202 games, rounds 1 to
  29), produced by `scripts/fetch_superleague_fixtures.py`. Games with a TBC
  kick-off time are given a provisional 12:00 UK lock and can be corrected on
  the Admin page.
* **Results:** entered by the admin on the Admin page.

## Points

| Outcome | Points |
| --- | --- |
| Correct winner | 3 |
| Correct winner and predicted margin within 6 of the actual margin | +2 |
| Exact score | +3 (maximum 8 a game) |
| Exact score reversed (wrong winner) | 2 |
| Anything else | 0 |

Draws are not allowed (golden point), so every prediction names a winner.
Table order: total points, then exact scores, then correct winners.

## Setting it up

1. **Create the Supabase project** at <https://supabase.com> (free plan).
   Region: London (eu-west-2) is closest.
2. In Supabase, open **SQL Editor**, paste in the whole of
   `supabase/schema.sql` and run it. Then do the same with
   `supabase/seed_fixtures.sql`.
3. **Create your admin login:** run `supabase/first_admin.sql` too, then open the site. The first person to visit chooses their name and PIN and becomes admin.
4. In Supabase go to **Project Settings > API** and copy the **Project URL**
   and the **anon public** key into `config.js`. The anon key is meant to be
   public. Never use the `service_role` key here.
5. **Turn on GitHub Pages:** repository **Settings > Pages**, source "Deploy
   from a branch", branch `main`, folder `/ (root)`.
6. Log in on the site as admin, open **Admin**, and add each player with a
   name and PIN. Send each person their own PIN privately.
7. Each player logs in and sets their team name. This can only be done once,
   and closes at the first kick-off of round 1.

## Club logos

The page shows coloured club badges by default. To use real logos, add PNGs
to `assets/logos/` named after the club (for example
`assets/logos/wigan-warriors.png`) and list the name in `LOGO_FILES` near the
top of `app.js`. The header logo is `assets/brand-logo.svg`.

## Updating fixtures

Re-run `python scripts/fetch_superleague_fixtures.py -o data/superleague_fixtures_2027.csv` to refresh the CSV, then
`python scripts/make_seed_sql.py` and run the new `supabase/seed_fixtures.sql`
in Supabase. Fixtures are matched on their Super League match id, so kick-off
changes are picked up and existing predictions and results are kept.

## Logo and club badges

* **Main logo:** save a PNG as `assets/logo.png` and the site uses it
  everywhere automatically (header and table). Until then the interim
  `assets/brand-logo.svg` shows. Best size: 1600 x 650 pixels (landscape,
  about 2.5 to 1), transparent background, designed to sit on dark navy.
* **Club badges:** loaded from the Super League website by image id (see
  `CLUBS` in `app.js`). To host one yourself, add `assets/logos/<slug>.png`
  and list the slug in `LOCAL_LOGOS`. If a badge cannot load, the club's
  initials in its colours show instead.
