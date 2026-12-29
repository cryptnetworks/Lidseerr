"""Verify the Lidseerr request worker against disposable Lidarr with local metadata."""
from contextlib import closing
import json
import os
from pathlib import Path
import sqlite3
import subprocess
import sys
import tempfile
from xml.etree import ElementTree

from targeting import (check, metadata, server, settle, snapshot, EXISTING, OTHER,
                       TARGET, NEW, NEW_TARGET)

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
        def add(owner, target):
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


        config = ElementTree.parse(root / "config.xml")
        data = dict(port=int(config.findtext("Port")), key=config.findtext("ApiKey"),
                    cases=[[EXISTING["id"], TARGET["id"]], [NEW["id"], NEW_TARGET["id"]]])
        script = Path(__file__).with_suffix(".mts")
        subprocess.run(["node", str(script)], check=True, text=True,
                       input=json.dumps(data), timeout=150)
        searches = settle(get)
        after, updated = snapshot(get)
        check(after[EXISTING["id"]] == artists_before[EXISTING["id"]], "Existing artist settings changed")
        check(updated[OTHER["id"]] == initial[OTHER["id"]], "Unrelated album changed")
        wanted = {TARGET["id"], NEW_TARGET["id"]}
        check({k for k, v in updated.items() if v[1]} == wanted | {OTHER["id"]}, "Unexpected monitoring")
        check(len(searches) == 2 and sorted(searches.values()) == sorted([[updated[k][0]] for k in wanted]),
              "Expected exactly one album-only search per target")
        check(get("queue")["totalRecords"] == 0, "Unexpected queue")
        print("Verified two album-only submissions and unchanged unrelated settings")


if __name__ == "__main__":
    if len(sys.argv) not in (2, 3):
        sys.exit("Usage: python3 requests.py [DOTNET] LIDARR_EXECUTABLE_OR_DLL")
    os.umask(0o077)
    with tempfile.TemporaryDirectory(prefix="lidseerr-requests-") as temp, metadata() as source:
        run(Path(temp).resolve(), [str(Path(p).resolve(strict=True)) for p in sys.argv[1:]], source)
