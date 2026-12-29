"""Exercise album-only targeting in an empty lab with a local metadata service."""
from contextlib import closing, contextmanager
from http.server import BaseHTTPRequestHandler, HTTPServer
import json
import os
from pathlib import Path
import sqlite3
import sys
import tempfile
from threading import Thread
import time
from urllib.parse import parse_qs, urlsplit
from uuid import NAMESPACE_URL, uuid5

from lab import TRACKS, server


def check(condition, reason):
    if not condition:
        raise RuntimeError(reason)


def identity(label):
    return str(uuid5(NAMESPACE_URL, "https://fixture.invalid/" + label))


def artist(name):
    return dict(id=identity(name), artistName=name, type="Group", artistAliases=[],
                genres=[], oldIds=[], images=[], links=[])


def album(owner, title, kind="Album"):
    key = owner["id"] + title
    releases = []
    for edition, names in [("Standard", TRACKS), ("Deluxe", TRACKS + ["Bonus", "Outro"])]:
        release = identity(key + edition)
        tracks = [
            dict(id=identity(release + name), artistId=owner["id"], trackName=name,
                 mediumNumber=1, trackPosition=n, trackNumber=str(n), durationMs=35000,
                 recordingId=identity(key + name), oldIds=[], oldRecordingIds=[])
            for n, name in enumerate(names, 1)
        ]
        releases.append(dict(id=release, oldIds=[], status="Official", country=[], label=[],
                             title=title, disambiguation=edition, tracks=tracks,
                             media=[dict(position=1, format="Digital Media")]))
    return dict(id=identity(key), artistId=owner["id"], title=title, type=kind,
                releaseDate="2020-01-01", secondaryTypes=[], releaseStatuses=["Official"],
                releases=releases, artists=[owner], oldIds=[], images=[], genres=[], links=[])


EXISTING = artist("Silent Ensemble")
NEW = artist("Silent Ensembles")
TARGET = album(EXISTING, "Echo")
OTHER = album(EXISTING, "Echoes")
EP = album(EXISTING, "Echo EP", "EP")
NEW_TARGET = album(NEW, "Echo")
DISCOGRAPHY = [TARGET, OTHER, EP, NEW_TARGET, album(NEW, "Other")]


@contextmanager
def metadata():
    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *_):
            pass

        def do_GET(self):
            url = urlsplit(self.path)
            args = parse_qs(url.query)
            data = None
            if url.path == "/search":
                artists = args["type"] == ["artist"]
                source = [EXISTING, NEW] if artists else DISCOGRAPHY
                field = "artistName" if artists else "title"
                data = [row for row in source if args["query"][0] in row[field].lower()]
            for record in [EXISTING, NEW]:
                if url.path == "/artist/" + record["id"]:
                    albums = [{k: a[k] for k in a if k not in ("releases", "artists")}
                              for a in DISCOGRAPHY if a["artistId"] == record["id"]]
                    data = dict(record, albums=albums)
            for a in DISCOGRAPHY:
                if url.path == "/album/" + a["id"]:
                    data = a
            body = json.dumps(data).encode()
            self.send_response(404 if data is None else 200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

    with HTTPServer(("127.0.0.1", 0), Handler) as api:
        thread = Thread(target=api.serve_forever, daemon=True)
        thread.start()
        try:
            yield "http://127.0.0.1:" + str(api.server_port)
        finally:
            api.shutdown()
            thread.join()


def settle(get):
    for _ in range(80):
        time.sleep(.25)
        commands = get("command")
        if any(task["status"] in ("queued", "started") for task in commands):
            continue
        check(all(task["status"] != "failed" for task in commands), "Lab command failed")
        searches = [task for task in commands if "search" in task["name"].lower()]
        check(all(task["name"] == "AlbumSearch" and task["status"] == "completed"
                  for task in searches), "Unexpected or incomplete search")
        return {task["id"]: task["body"]["albumIds"] for task in searches}
    raise TimeoutError("Lab commands still active")


def select(rows, owner, group):
    matches = [a for a in rows if group and owner and a.get("foreignAlbumId") == group
               and a.get("artist", {}).get("foreignArtistId") == owner]
    if len(matches) != 1 or matches[0]["albumType"] != "Album":
        return None
    return matches[0]


def snapshot(get):
    rows = get("artist")
    artists = {a["foreignArtistId"]: a for a in rows}
    check(len(rows) == len(artists), "Duplicate artist identity")
    protected = ("id", "path", "qualityProfileId", "metadataProfileId", "tags",
                 "monitored", "monitorNewItems")
    state = {key: tuple(row[k] for k in protected) for key, row in artists.items()}
    albums = {}
    for row in get("album"):
        group = row["foreignAlbumId"]
        check(group not in albums, "Duplicate release group")
        record = next(a for a in DISCOGRAPHY if a["id"] == group)
        check(row["artistId"] == artists[record["artistId"]]["id"], "Mismatched artist")
        editions = {r["foreignReleaseId"]: (r["disambiguation"], r["trackCount"])
                    for r in row["releases"]}
        expected = {r["id"]: (r["disambiguation"], len(r["tracks"])) for r in record["releases"]}
        check(editions == expected and len(row["releases"]) == len(expected),
              "Release identity changed")
        monitored = [r["foreignReleaseId"] for r in row["releases"] if r["monitored"]]
        check(len(monitored) == 1, "Ambiguous release selection")
        albums[group] = (row["id"], row["monitored"], monitored[0])
    return state, albums


def run(root, command, source):
    with server(root, command) as get:
        check(not get("artist") and not get("album") and not get("indexer") and
              not get("downloadclient") and not get("queue")["totalRecords"], "Expected fresh lab")
    music = root / "music"
    music.mkdir()
    with closing(sqlite3.connect(root / "lidarr.db")) as db, db:
        db.execute("INSERT INTO Tags (Id, Label) VALUES (1, 'lab')")
        db.execute("INSERT INTO Config(Key, Value) VALUES ('metadatasource',?)", (source,))
        db.execute("""INSERT INTO RootFolders
                   (Id, Path, Name, DefaultQualityProfileId, DefaultMetadataProfileId, DefaultTags)
                   VALUES (1, ?, 'Lab', 1, 1, '[]')""", (str(music),))
    with server(root, command, request_lab=True) as get:
        artists = get("artist/lookup", term="Silent Ensemble")
        albums = get("album/lookup", term="Echo")
        check({a["foreignArtistId"] for a in artists} == {EXISTING["id"], NEW["id"]}, "Wrong artists")
        check({a["foreignAlbumId"] for a in albums} == {a["id"] for a in DISCOGRAPHY[:4]}, "Wrong groups")
        check(not get("album/lookup", term="Absent"), "Expected no lookup results")
        print("lookups: two similar artists, two Echo albums, Echoes, EP and empty result")
        check(select(albums, EXISTING["id"], EP["id"]) is None and
              select(albums, EXISTING["id"], None) is None and
              select(albums * 2, EXISTING["id"], TARGET["id"]) is None and
              select(albums, NEW["id"], TARGET["id"]) is None, "Unsafe identity accepted")
        profile = get("metadataprofile/1")
        check(profile["name"] == "Standard" and
              [t["albumType"]["name"] for t in profile["primaryAlbumTypes"] if t["allowed"]]
              == ["Album"], "Unexpected lab metadata profile")

        def add(owner, target):
            check(select(albums, owner["id"], target["id"]), "Unsupported new artist target")
            get("artist", send=dict(foreignArtistId=owner["id"], artistName=owner["artistName"],
                                    qualityProfileId=1, metadataProfileId=1, rootFolderPath=str(music),
                                    monitored=True, monitorNewItems="none", tags=[1],
                                    addOptions=dict(albumsToMonitor=[target["id"]],
                                                    searchForMissingAlbums=False)))

        add(EXISTING, OTHER)
        check(not settle(get), "Artist setup triggered a search")
        artists_before, initial = snapshot(get)
        check(artists_before[EXISTING["id"]][2:] == (1, 1, [1], True, "none"),
              "Wrong existing artist settings")
        check(set(initial) == {TARGET["id"], OTHER["id"]} and not initial[TARGET["id"]][1]
              and initial[OTHER["id"]][1], "Unexpected initial monitoring or EP")
        print("baseline: one monitored sibling, one unmonitored target, EP filtered")

        searches = {}
        submitted = set()

        def submit(owner, group):
            key = (owner["id"], group["id"])
            if key in submitted:
                return
            check(select(albums, *key), "Ambiguous or excluded metadata")
            before, old = snapshot(get)
            if owner["id"] in before:
                rows = get("album", foreignAlbumId=group["id"])
                target = select(rows, *key)
                check(target and old[group["id"]][:2] == (target["id"], False),
                      "Expected one unmonitored existing target")
                get("album/monitor", send=dict(albumIds=[target["id"]], monitored=True))
            else:
                add(owner, group)
            check(settle(get) == searches, "Unexpected automatic search")
            after, updated = snapshot(get)
            check(all(after.get(k) == v for k, v in before.items()), "Changed existing artist")
            check(set(after) == set(before) | {owner["id"]}, "Unexpected artist mutation")
            if owner["id"] not in before:
                added = after[owner["id"]]
                check(Path(added[1]).parent == music and added[2:] == (1, 1, [1], True, "none"),
                      "Wrong profile, path, tags or monitoring")
            check(all(updated.get(k) == v for k, v in old.items() if k != group["id"]),
                  "Changed unrelated albums")
            check({k for k, v in updated.items() if v[1]} ==
                  {k for k, v in old.items() if v[1]} | {group["id"]}, "Unsafe targeting")
            check(EP["id"] not in updated, "Filtered EP added")
            local = updated[group["id"]][0]
            check(select(get("album", foreignAlbumId=group["id"]), *key)["id"] == local,
                  "Group identity failed to round-trip")
            task = get("command", send=dict(name="AlbumSearch", albumIds=[local]))
            searches[task["id"]] = [local]
            check(settle(get) == searches and get("queue")["totalRecords"] == 0, "Wrong search")
            check(snapshot(get) == (after, updated), "Search modified library settings")
            submitted.add(key)

        for label, owner, group in [("existing", EXISTING, TARGET), ("new", NEW, NEW_TARGET)]:
            submit(owner, group)
            submit(owner, group)
            check(settle(get) == searches, "Duplicate submission started another search")
            print(label, "target only, no automatic search, one explicit empty search, repeat suppressed")
        check(len(searches) == 2 and len(snapshot(get)[1]) == 4, "Incomplete experiment")


if __name__ == "__main__":
    if len(sys.argv) not in (2, 3):
        sys.exit("Usage: python3 targeting.py [DOTNET] LIDARR_EXECUTABLE_OR_DLL")
    os.umask(0o077)
    with tempfile.TemporaryDirectory(prefix="lidseerr-target-") as temp, metadata() as source:
        run(Path(temp).resolve(), [str(Path(p).resolve(strict=True)) for p in sys.argv[1:]], source)
