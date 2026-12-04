#!/usr/bin/env python3
"""
Fetch Super League fixtures from the superleague.co.uk match centre and write a CSV.

How it works
------------
The match centre is built with htmx. Each "match week" in the arrow carousel is a
<div class="carousel-item" data-week="NNNN"> and clicking the arrow simply calls

    GET /match-centre?week=<id>&cat=men      (with header HX-Request: true)

which returns an HTML fragment containing that week's fixtures. So this script:
  1. loads /match-centre once to read the list of week ids and the team list,
  2. requests each week's fragment (politely, with a delay),
  3. parses each match card and writes one CSV row per fixture.

Usage
-----
    pip install requests beautifulsoup4
    python fetch_superleague_fixtures.py                 # 2027 (current default season)
    python fetch_superleague_fixtures.py -o out.csv --delay 2

Notes
-----
* Kick-off "00:00" on the site means time not yet confirmed: written as TBC.
* For French home games the site shows local (CET/CEST) time plus "UK Time: hh:mm";
  the CSV keeps both, with kickoff_uk always UK time.
* Dates on the site have no year. The season is assumed to run in one calendar year
  (--year, default 2027).
* Byes ("SL Bye") are skipped unless --include-byes is passed.
"""
import argparse
import csv
import re
import sys
import time
from datetime import datetime

import requests
from bs4 import BeautifulSoup

BASE = "https://www.superleague.co.uk/match-centre"
UA = "Mozilla/5.0 (private fixtures script; low volume)"
CAT = "men"

FIELDS = [
    "round", "date", "day", "kickoff_uk", "kickoff_local", "time_confirmed",
    "home_team", "away_team", "venue", "match_id", "match_url", "week_id",
]


def get(session, params=None, htmx=False):
    headers = {"HX-Request": "true"} if htmx else {}
    for attempt in range(4):
        try:
            r = session.get(BASE, params=params, headers=headers, timeout=30)
            r.raise_for_status()
            return r.text
        except requests.RequestException as e:
            if attempt == 3:
                raise
            wait = 2 ** (attempt + 1)
            print(f"  retrying in {wait}s ({e})", file=sys.stderr)
            time.sleep(wait)


def read_index(html):
    soup = BeautifulSoup(html, "html.parser")
    weeks = []
    for item in soup.select(f"#nav-{CAT} .weeks-carousel .carousel-item[data-week]"):
        label = item.get_text(" ", strip=True)
        m = re.search(r"(\d+)", label)
        weeks.append((m.group(1) if m else label, item["data-week"]))
    teams = {
        o["value"]: o.get_text(strip=True)
        for o in soup.select(f"#match-filters-{CAT} select[name=teamId] option")
        if o.get("value")
    }
    return weeks, teams


def logo_team_id(img):
    m = re.search(r"/(\d+)_full\.", img.get("src", "")) if img else None
    return m.group(1) if m else ""


def parse_week(html, round_no, week_id, teams, year, include_byes):
    soup = BeautifulSoup(html, "html.parser")
    row = soup.select_one(f"#row-matches-{CAT}") or soup
    rows, day_label = [], ""
    for el in row.select(".day-label, .match-card"):
        classes = el.get("class", [])
        if "day-label" in classes:
            day_label = el.get_text(strip=True)
            continue
        logos = el.select(".fixture-logo img")
        home_id = logo_team_id(logos[0]) if len(logos) > 0 else ""
        away_id = logo_team_id(logos[1]) if len(logos) > 1 else ""
        home, away = teams.get(home_id, home_id), teams.get(away_id, away_id)
        if not include_byes and "Bye" in f"{home}{away}":
            continue

        ko_el = el.select_one(".ko")
        ko_local = ko_el.get_text(strip=True) if ko_el else ""
        venue_raw = el.select_one(".timezone")
        venue_raw = " ".join(venue_raw.get_text(" ", strip=True).split()) if venue_raw else ""
        uk = re.search(r"UK Time:\s*(\d{1,2}:\d{2})", venue_raw)
        venue = re.sub(r"UK Time:\s*\d{1,2}:\d{2}\s*\|?\s*", "", venue_raw).strip()
        ko_uk = uk.group(1) if uk else ko_local
        # 00:00 (and the occasional 00:30 placeholder) means not yet confirmed
        confirmed = ko_local not in ("", "00:00", "00:30")

        link = el.select_one('a[href*="/match-centre/"]')
        href = link["href"] if link else ""
        mid = re.search(r"(\d+)$", href)

        try:
            d = datetime.strptime(f"{day_label} {year}", "%a %d %b %Y")
            date_iso, day = d.strftime("%Y-%m-%d"), d.strftime("%a")
        except ValueError:
            date_iso, day = "", day_label

        rows.append({
            "round": round_no,
            "date": date_iso,
            "day": day,
            "kickoff_uk": ko_uk if confirmed else "TBC",
            "kickoff_local": ko_local if confirmed else "TBC",
            "time_confirmed": "Y" if confirmed else "N",
            "home_team": home,
            "away_team": away,
            "venue": venue or "TBC",
            "match_id": mid.group(1) if mid else "",
            "match_url": f"https://www.superleague.co.uk{href}" if href else "",
            "week_id": week_id,
        })
    return rows


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("-o", "--output", default="superleague_fixtures_2027.csv")
    ap.add_argument("--year", type=int, default=2027)
    ap.add_argument("--delay", type=float, default=1.5, help="seconds between requests")
    ap.add_argument("--include-byes", action="store_true")
    args = ap.parse_args()

    s = requests.Session()
    s.headers["User-Agent"] = UA
    weeks, teams = read_index(get(s))
    if not weeks:
        sys.exit("No match weeks found: the page layout may have changed.")
    print(f"Found {len(weeks)} match weeks, {len(teams)} teams", file=sys.stderr)

    all_rows = []
    for round_no, week_id in weeks:
        time.sleep(args.delay)
        html = get(s, params={"week": week_id, "cat": CAT}, htmx=True)
        rows = parse_week(html, round_no, week_id, teams, args.year, args.include_byes)
        print(f"  Round {round_no}: {len(rows)} fixtures", file=sys.stderr)
        all_rows.extend(rows)

    with open(args.output, "w", newline="", encoding="utf-8") as f:
        w = csv.DictWriter(f, fieldnames=FIELDS)
        w.writeheader()
        w.writerows(all_rows)
    tbc = sum(r["time_confirmed"] == "N" for r in all_rows)
    print(f"Wrote {len(all_rows)} fixtures to {args.output} ({tbc} with TBC kick-off)", file=sys.stderr)


if __name__ == "__main__":
    main()
