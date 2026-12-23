# readlog.py tv-log.zip [HH:MM[:SS]]: what the TV noted on the last day, from that time on, in this computer's time zone.
# TZ=Europe/Paris in front of it names another one. "ser" is the helper, "ui" the launcher page.
import datetime, json, sys, zipfile

DAY_MS = 86_400_000


def build(part):
    return part.get("build", {}).get("version")


report = json.loads(zipfile.ZipFile(sys.argv[1]).read("report.json"))
since = sys.argv[2] if len(sys.argv) > 2 else ""
logs = report["tv"].get("logs", {})
records = sorted(logs.get("records", []), key=lambda record: record["at"])
print(f"helper {build(logs)}, page {build(logs.get('ui', {}))}, saved {report.get('created_at')}, {len(records)} records")
for record in records:
    at = datetime.datetime.fromtimestamp(record["at"] / 1000)
    if since and (records[-1]["at"] - record["at"] > DAY_MS or at.strftime("%H:%M:%S") < since):
        continue
    data = json.dumps(record.get("data")).replace('"', "")
    print(at.strftime("%m-%d %H:%M:%S.%f")[:-4], record["source"][:3], record["event"], data)
