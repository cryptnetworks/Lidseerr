"""Real Lidarr queue and administrator recovery with disposable silent files only."""
from contextlib import closing
import hashlib
import json
import os
from pathlib import Path
import secrets
import sqlite3
import subprocess
import sys
import tempfile
import time
from xml.etree import ElementTree

from lab import TRACKS, fixture, seed, server

DELUXE = TRACKS + ["Bonus", "Outro"]


def require(condition, message):
    if not condition:
        raise RuntimeError(message)


def probe(data, *flags):
    cli = Path(__file__).with_name("probe.mts")
    output = subprocess.check_output(["node", cli, *flags], input=json.dumps(data).encode())
    return json.loads(output)


def command_done(get, files=None):
    task = get("command", lab_files=files)
    for _ in range(80):
        status = get(f"command/{task['id']}")["status"]
        if status == "completed":
            return
        require(status in ("queued", "started"), "Lab command failed")
        time.sleep(.25)
    raise TimeoutError("Lab command timed out")


def catalog(get, release_id):
    return dict(albumId=1, releases=get("album/1")["releases"], trackReleaseId=release_id,
                tracks=get("track", albumReleaseId=release_id))


def preview(get, items):
    candidates = {item.get("albumReleaseId") for item in items}
    require(len(candidates) == 1, "Ambiguous preview")
    release = candidates.pop()
    require(type(release) is int and release > 0, "Missing release ID")
    return dict(**catalog(get, release), manual=items)


def observations(get, download_id):
    return get("manualimport", downloadId=download_id, replaceExistingFiles="false")


def corrected_files(items, folder, download_id, expected):
    # Emulate a staff action exclusively in this test. Never issue it from the classifier.
    require(len(items) == 6, "Expected six lab files")
    files = []
    tracks = set()
    for item in items:
        path = Path(item["path"]).resolve(strict=True)
        require(path.parent == folder and path.suffix == ".wav" and not item["rejections"]
                and item["albumReleaseId"] == 2 and item["album"]["id"] == 1
                and item["downloadId"] == download_id and len(item["tracks"]) == 1,
                "Unconfirmed lab file")
        track_id = item["tracks"][0]["id"]
        tracks.add(track_id)
        files.append(dict(path=str(path), artistId=1, albumId=1, albumReleaseId=2,
                          trackIds=[track_id], quality=item["quality"], downloadId=download_id))
    require(tracks == set(expected) and len({f["path"] for f in files}) == 6,
            "Unexpected track or duplicate path")
    return files


def delivery_checks(root, get, download_id):
    # The application can read this temporary Lidarr instance only. Each check
    # runs in a fresh process against the same private Lidseerr SQLite database.
    config = ElementTree.parse(root / "config.xml")
    artists = get("artist")
    album = get("album/1")
    require(len(artists) == 1 and artists[0]["id"] == album["artistId"] == 1,
            "Unexpected artist identity")
    releases = {r["id"]: r for r in album["releases"]}
    require(set(releases) == {1, 2} and releases[1]["monitored"] and not releases[2]["monitored"],
            "Unexpected initial edition")
    app = root / "lidseerr"
    app.mkdir(mode=0o700)
    # Pass only the expected fingerprint. The application must learn the
    # download from the private queue, even when this first check fails.
    identity = json.dumps([1, download_id], separators=(",", ":"), ensure_ascii=False)
    data = dict(port=int(config.findtext("Port")), key=config.findtext("ApiKey"),
                artist=artists[0]["foreignArtistId"], group=album["foreignAlbumId"],
                release=releases[2]["foreignReleaseId"],
                fingerprint=hashlib.sha256(identity.encode()).hexdigest(),
                tracks=sorted(t["id"] for t in get("track", albumReleaseId=2)),
                passwords={name: secrets.token_urlsafe(32) for name in ("operator", "listener", "reviewer")})
    script = Path(__file__).resolve().with_name("delivery.mts")
    env = {"HOME": str(app), "LIDSEERR_DATA": str(app),
           "TMPDIR": str(app), "PATH": os.environ["PATH"]}
    if os.environ.get("LIDSEERR_BETA_BROWSER") == "1":
        env["LIDSEERR_BETA_BROWSER"] = "1"
        if "PLAYWRIGHT_BROWSERS_PATH" in os.environ:
            env["PLAYWRIGHT_BROWSERS_PATH"] = os.environ["PLAYWRIGHT_BROWSERS_PATH"]

    def check(stage):
        subprocess.run(["node", str(script)], check=True, text=True, timeout=60,
                       cwd=app, input=json.dumps(dict(data, stage=stage)),
                       env=env)

    return check


def run(root, command, delivery=False):
    with server(root, command) as get:
        require(get("queue")["totalRecords"] == 0, "Expected new instance")
    seed(root, editions=True)
    watch = root / "watch"
    watch.mkdir()
    nzb = root / "nzb"
    nzb.mkdir()
    with closing(sqlite3.connect(root / "lidarr.db")) as db, db:
        db.execute("""INSERT INTO DownloadClients
            (Name,Enable,Implementation,ConfigContract,Settings,Tags,
             RemoveCompletedDownloads,RemoveFailedDownloads,Priority)
            VALUES ('Lab',1,'UsenetBlackhole','UsenetBlackholeSettings',?,'[]',0,0,1)""",
                   (json.dumps(dict(watchFolder=str(watch), nzbFolder=str(nzb))),))
    folder = watch / "Test Ensemble - Silent Test (2026) [WAV]"
    fixture(folder, DELUXE[:-1])
    with server(root, command, queue_lab=True) as get:
        command_done(get)
        initial = get("queue")
        require(initial["totalRecords"] == 1 and initial["records"][0]["albumId"] == 1,
                "Expected one known lab download")
        download_id = initial["records"][0]["downloadId"]
        require(download_id, "Missing download identity")
        check = delivery_checks(root, get, download_id) if delivery else lambda _: None
        check("start")
        for name, titles, release in [("standard", TRACKS, 1), ("deluxe", DELUXE, 2)]:
            fixture(root / name, titles)
            items = get("manualimport", folder=root / name, replaceExistingFiles="false")
            result = probe(preview(get, items), "--edition")
            require(result["releaseId"] == release and result["name"] == name and result["missingTracks"] == 0
                    and result["mappedTracks"] == len(titles)
                    and all(not i["rejections"] for i in items), "Wrong edition")
            print(name, result)

        # Lidarr waits 30 seconds for a stable watch directory before processing it.
        time.sleep(31)
        command_done(get)
        for _ in range(40):
            queue = get("queue")
            if any(r.get("trackedDownloadState") == "importFailed" for r in queue["records"]):
                break
            time.sleep(.25)
        held = preview(get, observations(get, download_id))
        result = probe(dict(**held, downloadId=download_id, queue=queue))
        require(result["listener"] == "Import under review"
                and result["staff"]["finding"] == "missing"
                and result["staff"]["edition"]["releaseId"] == 2
                and result["staff"]["edition"]["missingTracks"] == 1, "Missing hold")
        print("hold", result)
        check("hold")
        expected = [t["id"] for t in held["tracks"]]
        fixture(root / "corrected", DELUXE)
        (root / "corrected" / "06 - Outro.wav").rename(folder / "06 - Outro.wav")
        items = observations(get, download_id)
        clean = probe(dict(**preview(get, items), downloadId=download_id, queue=get("queue")))
        require(clean["staff"]["finding"] == "review" and clean["listener"] == "Import under review",
                "Stale queue warning should require review")
        print("corrected preview", clean["staff"]["guidance"])
        files = corrected_files(items, folder, download_id, expected)
        require(not get("trackfile", albumId=1), "Preview must not count as recovery")
        check("corrected")
        release_id = result["staff"]["edition"]["releaseId"]
        command_done(get, files[:-1])
        partial = probe(dict(**catalog(get, release_id), releaseId=release_id, expectedIds=expected,
                             files=get("trackfile", albumId=1)), "--recovery")
        require(partial == dict(state="incomplete", covered=5, expected=6), "Expected partial coverage")
        print("partial", partial)
        check("partial")
        command_done(get, files[-1:])
        imported = get("trackfile", albumId=1)
        recovery = probe(dict(**catalog(get, release_id), releaseId=release_id, expectedIds=expected,
                              files=imported), "--recovery")
        require(recovery == dict(state="imported", covered=6, expected=6)
                and len(imported) == 6, "Missing release coverage")
        for item in imported:
            path = Path(item["path"]).resolve(strict=True)
            require(path.is_relative_to(root / "music") and path.stat().st_size == item["size"],
                    "Invalid lab file evidence")
        print("recovery", recovery)
        check("finished")
        check("restart")


if __name__ == "__main__":
    delivery = sys.argv[1:2] == ["--delivery"]
    args = sys.argv[2:] if delivery else sys.argv[1:]
    if len(args) not in (1, 2):
        sys.exit("Usage: python3 editions.py [--delivery] [DOTNET] LIDARR_EXECUTABLE_OR_DLL")
    os.umask(0o077)
    with tempfile.TemporaryDirectory(prefix="lidseerr-editions-") as temp:
        run(Path(temp).resolve(), [str(Path(p).resolve(strict=True)) for p in args], delivery)
