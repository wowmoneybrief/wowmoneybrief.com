#!/usr/bin/env python3
"""Rebuild wowmoneybrief.com/feed.xml from the Muse feed via rss2json,
with episode audio self-hosted on GitHub Releases.

Why self-hosted audio (18 Dec 2026): the Muse media host does not stream
to web players (Apple Podcasts web player errors, Spotify web player
stalls at 0:00, the site's own <audio> element reports "Unable to play
media"). Podcast apps fetch enclosures server-side and work, but web
playback does not. So each episode MP3 is uploaded once to a GitHub
Release (audio-<year> on wowmoneybrief/wowmoneybrief.com) and the feed
enclosures point there. GUIDs never change, so directories keep the
same episodes and simply fetch audio from the new address.

Guards (last good feed always stays live): refuse to write if the fetch
fails, returns fewer episodes than the current feed.xml, drops any
existing GUID, an episode's MP3 cannot be found locally by exact byte
size, or an asset upload/verification fails.

Usage: feed_sync.py <feed.xml path>
Prints: feed rebuilt line, then NEWEST <guid> <enclosure-url> <title>
"""
import glob, json, os, sys, urllib.parse, urllib.request, urllib.error, uuid
import xml.etree.ElementTree as ET
from email.utils import format_datetime
from datetime import datetime, timezone

sys.path.insert(0, "/opt/muse/skills/custom-connector-setup/bin")
from dynamic_credentials import add_surrogate_to_request, read_json_response

ITUNES = "http://www.itunes.com/dtds/podcast-1.0.dtd"
ATOM = "http://www.w3.org/2005/Atom"
PODCAST = "https://podcastindex.org/namespace/1.0"
for prefix, uri in [("itunes", ITUNES), ("atom", ATOM), ("podcast", PODCAST)]:
    ET.register_namespace(prefix, uri)

SRC = "https://muse.ai/podcasts/feed/1498785053309565/a9b1cb22-4ea3-40ed-ae59-abc09d351ac4"
FEED_URL = "https://wowmoneybrief.com/feed.xml"
OWNER_NAME = "WOW Money Brief"
OWNER_EMAIL = "hello@wowmoneybrief.com"
COVER_URL = "https://wowmoneybrief.com/podcast-cover.jpg"
DESC = ("Wealth Over Worry — a daily money brief with Ally and Jordan: markets "
        "and crypto, plus one practical money move, in about seven minutes. "
        "News and education only, not financial advice.")
REPO = "wowmoneybrief/wowmoneybrief.com"
API = "https://api.github.com"
UPLOADS = "https://uploads.github.com"
PODCASTS_DIR = "/home/hatch/workspace/podcasts"


def q(ns, tag): return f"{{{ns}}}{tag}"


def sub(parent, ns, tag, text=None):
    el = ET.SubElement(parent, q(ns, tag) if ns else tag)
    if text is not None: el.text = text
    return el


def gh_call(method, path, body=None, timeout=60):
    req = urllib.request.Request(API + path, method=method)
    req.add_header("Accept", "application/vnd.github+json")
    req.add_header("X-GitHub-Api-Version", "2022-11-28")
    data = None
    if body is not None:
        data = json.dumps(body).encode()
        req.add_header("Content-Type", "application/json")
    add_surrogate_to_request(req, "custom.github", allowed_hosts=["api.github.com"])
    try:
        with urllib.request.urlopen(req, data=data, timeout=timeout) as r:
            return r.status, read_json_response(r)
    except urllib.error.HTTPError as e:
        return e.code, {"error": e.read().decode(errors="replace")[:500]}


def fetch_items():
    u = ("https://api.rss2json.com/v1/api.json?rss_url="
         + urllib.parse.quote(SRC, safe="") + "&count=100")
    req = urllib.request.Request(u, headers={"User-Agent": "Mozilla/5.0"})
    d = json.loads(urllib.request.urlopen(req, timeout=60).read())
    assert d.get("status") == "ok", f"rss2json status {d.get('status')}"
    items = d.get("items", [])
    assert items, "rss2json returned no items"
    for it in items:
        assert it.get("guid"), "item without GUID"
        enc = it.get("enclosure") or {}
        assert enc.get("link"), "item without enclosure"
        assert int(enc.get("length") or 0) > 0, "item without enclosure length"
    return items


def parse_pub(pub):
    try:
        return datetime.strptime(pub, "%Y-%m-%d %H:%M:%S").replace(tzinfo=timezone.utc)
    except Exception:
        return None


def release_url(guid, year):
    return f"https://github.com/{REPO}/releases/download/audio-{year}/{guid}.mp3"


def get_or_create_release(year):
    st, out = gh_call("GET", f"/repos/{REPO}/releases/tags/audio-{year}")
    if st == 200:
        return out["id"]
    assert st == 404, f"release lookup audio-{year}: {st} {out}"
    st, out = gh_call("POST", f"/repos/{REPO}/releases", {
        "tag_name": f"audio-{year}",
        "name": f"WOW Money Brief episode audio {year}",
        "body": "Episode MP3 files served to podcast apps, web players and the website player."})
    assert st == 201, f"release create audio-{year}: {st} {out}"
    return out["id"]


def list_assets(release_id):
    assets, page = {}, 1
    while True:
        st, out = gh_call("GET", f"/repos/{REPO}/releases/{release_id}/assets?per_page=100&page={page}")
        assert st == 200, f"asset list: {st} {out}"
        for a in out:
            assets[a["name"]] = a
        if len(out) < 100:
            return assets
        page += 1


def local_mp3_by_size(length):
    hits = [f for f in glob.glob(f"{PODCASTS_DIR}/*/*.mp3") if os.path.getsize(f) == length]
    assert len(hits) == 1, f"local MP3 match for size {length}: {hits}"
    return hits[0]


def upload_asset(release_id, guid, path):
    data = open(path, "rb").read()
    url = f"{UPLOADS}/repos/{REPO}/releases/{release_id}/assets?name={guid}.mp3"
    req = urllib.request.Request(url, method="POST", data=data)
    req.add_header("Content-Type", "audio/mpeg")
    req.add_header("Accept", "application/vnd.github+json")
    add_surrogate_to_request(req, "custom.github",
                             allowed_hosts=["uploads.github.com", "api.github.com"])
    with urllib.request.urlopen(req, timeout=240) as r:
        return r.status, read_json_response(r)


def verify_asset(guid, year):
    url = release_url(guid, year)
    req = urllib.request.Request(url, headers={"Range": "bytes=0-1023",
                                                "User-Agent": "Mozilla/5.0"})
    with urllib.request.urlopen(req, timeout=60) as r:
        body = r.read()
        assert r.status in (200, 206), f"{guid}: HTTP {r.status}"
        assert len(body) >= 512, f"{guid}: short read {len(body)}"
        assert body[:3] == b"ID3" or body[0] == 0xFF, f"{guid}: not MP3 bytes"


def ensure_assets(items):
    """Upload any missing episode MP3s; return {guid: release_url}."""
    by_year = {}
    for it in items:
        dt = parse_pub(it.get("pubDate", ""))
        year = dt.year if dt else datetime.now(timezone.utc).year
        by_year.setdefault(year, []).append(it)
    urls = {}
    for year, group in by_year.items():
        rid = get_or_create_release(year)
        assets = list_assets(rid)
        for it in group:
            guid = it["guid"]
            length = int(it["enclosure"]["length"])
            name = f"{guid}.mp3"
            have = assets.get(name)
            if have and have.get("size") == length:
                urls[guid] = release_url(guid, year)
                continue
            if have:  # wrong size: delete, then re-upload
                st, out = gh_call("DELETE", f"/repos/{REPO}/releases/assets/{have['id']}")
                assert st == 204, f"asset delete {name}: {st} {out}"
            path = local_mp3_by_size(length)
            try:
                st, out = upload_asset(rid, guid, path)
            except Exception:
                # one retry, but only if the asset is still absent
                assets = list_assets(rid)
                if name not in assets:
                    st, out = upload_asset(rid, guid, path)
                else:
                    st, out = 201, assets[name]
            assert st == 201, f"asset upload {name}: {st} {out}"
            urls[guid] = release_url(guid, year)
        # verify every asset in this year streams
        for it in group:
            verify_asset(it["guid"], year)
    return urls


MIRROR_COUNT = 2  # latest N episodes get proxy player URLs (Route 1)
PROXY_BASE = "https://wow-push.wowmoneybrief.workers.dev/audio"


def mirror_latest(items, site_dir):
    """Return Cloudflare-proxy player URLs for the latest MIRROR_COUNT
    episodes (Route 1, locked 20 Dec 2026).

    The wow-push Worker streams the GitHub Releases MP3 with CORS +
    Range, so the PWA service worker can cache a readable copy and
    range-slice it offline — the same offline behaviour the same-origin
    mirror gave, without adding ~7 MB of permanent git history per day.
    Feed enclosures stay on GitHub Releases for podcast apps; only the
    website player uses the proxy. No files are copied or pruned here;
    the two mirrored MP3s from 20 Dec stay until the Mon 21 Dec 07:00
    rotation proof, then are removed by hand. Returns
    (proxy_urls {guid: https://…/audio/<guid>.mp3}, []).
    """
    keep = {}
    for it in items[:MIRROR_COUNT]:
        guid = it["guid"]
        keep[guid] = f"{PROXY_BASE}/{guid}.mp3"
        print(f"PROXY {guid} {keep[guid]}")
    return keep, []


def current_count(path):
    try:
        ch = ET.parse(path).getroot().find("channel")
        return len(ch.findall("item")), {i.findtext("guid") for i in ch.findall("item")}
    except Exception:
        return 0, set()


def newest_sgt_date(items):
    from datetime import timedelta
    dates = [parse_pub(it.get("pubDate", "")) for it in items]
    dates = [d for d in dates if d]
    if not dates:
        return None
    return (max(dates) + timedelta(hours=8)).date()


def main(path):
    import time
    from datetime import timedelta
    items = fetch_items()
    # Freshness retry: if the source feed has not yet picked up today's
    # episode (publish finished late, or rss2json cache lag), wait and
    # refetch rather than pushing yesterday's feed as final.
    today_sgt = (datetime.now(timezone.utc) + timedelta(hours=8)).date()
    # Wait up to ~24 minutes: episode runs finish 13-43 min after their
    # scheduled start (14-18 Dec 2026 record), so a short retry can miss
    # a late publish entirely and leave yesterday's feed live all day.
    for attempt in range(12):
        if newest_sgt_date(items) == today_sgt:
            break
        print(f"newest episode is {newest_sgt_date(items)}, expected {today_sgt} - waiting 120s (retry {attempt + 1}/12)")
        time.sleep(120)
        items = fetch_items()
    if newest_sgt_date(items) != today_sgt:
        print(f"STALE newest episode {newest_sgt_date(items)} != today {today_sgt} - proceeding with last good data")
    cur_n, cur_guids = current_count(path)
    new_guids = {it["guid"] for it in items}
    assert len(items) >= cur_n, f"fetched {len(items)} < current {cur_n} - refusing"
    assert cur_guids <= new_guids, "fetched feed missing existing GUIDs - refusing"

    items.sort(key=lambda it: parse_pub(it.get("pubDate", "")) or datetime.min.replace(tzinfo=timezone.utc),
               reverse=True)  # newest first

    urls = ensure_assets(items)
    site_dir = os.path.dirname(os.path.abspath(__file__))
    mirror_urls, _pruned = mirror_latest(items, site_dir)

    rss = ET.Element("rss"); rss.set("version", "2.0")
    ch = sub(rss, None, "channel")
    sub(ch, None, "title", "WOW Money Brief")
    sub(ch, None, "link", "https://wowmoneybrief.com")
    sub(ch, None, "description", DESC)
    sub(ch, None, "language", "en")
    sub(ch, None, "lastBuildDate", format_datetime(datetime.now(timezone.utc)))
    sub(ch, ITUNES, "author", OWNER_NAME)
    sub(ch, ITUNES, "explicit", "false")
    sub(ch, ITUNES, "type", "episodic")
    sub(ch, ITUNES, "image").set("href", COVER_URL)
    owner = sub(ch, ITUNES, "owner")
    sub(owner, ITUNES, "name", OWNER_NAME)
    sub(owner, ITUNES, "email", OWNER_EMAIL)
    cat = sub(ch, ITUNES, "category"); cat.set("text", "Education")
    sub(cat, ITUNES, "category").set("text", "Self-Improvement")
    a = sub(ch, ATOM, "link")
    a.set("href", FEED_URL); a.set("rel", "self"); a.set("type", "application/rss+xml")
    sub(ch, PODCAST, "guid", str(uuid.uuid5(uuid.NAMESPACE_URL, FEED_URL)))
    locked = sub(ch, PODCAST, "locked", "yes"); locked.set("owner", OWNER_EMAIL)
    img = sub(ch, None, "image")
    sub(img, None, "url", COVER_URL); sub(img, None, "title", "WOW Money Brief")
    sub(img, None, "link", "https://wowmoneybrief.com")

    for it in items:
        item = sub(ch, None, "item")
        sub(item, None, "title", it.get("title", ""))
        sub(item, None, "description", it.get("description", ""))
        sub(item, None, "guid", it["guid"])
        pub = it.get("pubDate", "")
        dt = parse_pub(pub)
        if dt: pub = format_datetime(dt)
        sub(item, None, "pubDate", pub)
        enc = it["enclosure"]
        e = sub(item, None, "enclosure")
        e.set("url", urls[it["guid"]]); e.set("length", str(enc.get("length", 0)))
        e.set("type", "audio/mpeg")
        if enc.get("duration"):
            sub(item, ITUNES, "duration", str(enc["duration"]))
        sub(item, ITUNES, "explicit", "false")

    tree = ET.ElementTree(rss)
    ET.indent(tree, space="  ")
    out = ET.tostring(rss, encoding="utf-8", xml_declaration=True)
    ET.fromstring(out)  # validate
    with open(path, "wb") as f: f.write(out)
    newest = items[0]
    # Player guard (18 Dec 2026 defect: a stale local index.html push
    # clobbered the live player back to yesterday's episode). Keep the
    # local index.html player src in lockstep with the newest episode's
    # same-origin mirror (20 Dec 2026: player uses /audio/<guid>.mp3 so
    # the PWA can cache and range-slice it offline; the feed enclosure
    # stays on GitHub Releases for podcast apps). Refuse to finish if
    # they disagree.
    import re as _re
    idx_path = os.path.join(os.path.dirname(os.path.abspath(__file__)), "index.html")
    if os.path.exists(idx_path):
        html = open(idx_path, encoding="utf-8").read()
        new_src = mirror_urls[newest["guid"]]
        html2, n = _re.subn(r'(<audio id="today-audio"[^>]*src=")[^"]*(")',
                            r"\g<1>" + new_src + r"\g<2>", html)
        if n == 0:
            raise SystemExit("PLAYER GUARD: today-audio element not found in index.html")
        if html2 != html:
            open(idx_path, "w", encoding="utf-8").write(html2)
            print(f"player src updated in local index.html -> {new_src}")
        check = _re.search(r'<audio id="today-audio"[^>]*src="([^"]*)"', html2)
        assert check and check.group(1) == new_src, "PLAYER GUARD: src mismatch after update"
        print("PLAYER GUARD OK: index.html player src == newest same-origin mirror")
    print(f"feed rebuilt: {len(items)} episodes (was {cur_n})")
    print(f"NEWEST {newest['guid']} {mirror_urls[newest['guid']]} {newest.get('title','')}")
    print(f"NEWEST-ENCLOSURE {urls[newest['guid']]}")


if __name__ == "__main__":
    main(sys.argv[1])
