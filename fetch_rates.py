"""Fetch the ACCESS Credit Exchange Calculator and write data/rates.csv (credits per resource unit)."""
import csv, datetime, html, re, urllib.request
from pathlib import Path

URL = "https://allocations.access-ci.org/exchange_calculator"
page = urllib.request.urlopen(URL, timeout=60).read().decode()
select = re.search(r'id="from_resource".*?</select>', page, re.S).group(0)
rows = []
for attrs, name in re.findall(r"<option([^>]*)>([^<]*)</option>", select):
    a = dict(re.findall(r'([\w-]+)="([^"]*)"', attrs))
    if "data-rate" in a:
        rows.append({"access_resource": html.unescape(name).strip(), "unit": a.get("data-unittype", ""),
                     "credits_per_unit": a["data-rate"],
                     "captured_at": datetime.date.today().isoformat(), "source": URL})
assert rows, "no rates found; page layout changed"
with open(Path(__file__).parent / "data" / "rates.csv", "w", newline="") as f:
    w = csv.DictWriter(f, fieldnames=list(rows[0])); w.writeheader(); w.writerows(rows)
print(len(rows), "rates")
