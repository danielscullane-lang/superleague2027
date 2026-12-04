-- Play-off placeholder games for 2027 (top-seven play-offs, Grand Final at
-- Old Trafford on Saturday 2 October 2027). Teams start as TBC and the admin
-- sets them on the Admin page once known. Dates for the eliminators and
-- semi-finals are provisional (the weekends before the Grand Final) and the
-- admin can correct them. Safe to re-run.
--   Round 30: Eliminators (2nd v 7th, 3rd v 6th, 4th v 5th)
--   Round 31: Semi-finals (league leaders at home)
--   Round 32: Grand Final
insert into fixtures (match_id, round, kickoff, time_confirmed, home_team, away_team, venue)
values
  ('PO-E1', 30, '2027-09-18 12:00 Europe/London'::timestamptz, false, 'TBC', 'TBC', 'Eliminator 1'),
  ('PO-E2', 30, '2027-09-18 12:00 Europe/London'::timestamptz, false, 'TBC', 'TBC', 'Eliminator 2'),
  ('PO-E3', 30, '2027-09-18 12:00 Europe/London'::timestamptz, false, 'TBC', 'TBC', 'Eliminator 3'),
  ('PO-S1', 31, '2027-09-25 12:00 Europe/London'::timestamptz, false, 'TBC', 'TBC', 'Semi-final 1'),
  ('PO-S2', 31, '2027-09-25 12:00 Europe/London'::timestamptz, false, 'TBC', 'TBC', 'Semi-final 2'),
  ('PO-GF', 32, '2027-10-02 12:00 Europe/London'::timestamptz, false, 'TBC', 'TBC', 'Old Trafford')
on conflict (match_id) do nothing;
