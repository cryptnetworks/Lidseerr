"""Disposable Lidarr 3.1.6.5079 lab. Never accepts an existing data or media directory."""
import http.client
import json
import os
from pathlib import Path
import secrets
import socket
import sqlite3
import struct
import subprocess
import sys
import tempfile
import time
import urllib.parse
import uuid
import wave
from contextlib import closing, contextmanager

VERSION = "3.1.6.5079"
ARTIST = "Test Ensemble"
ALBUM = "Silent Test"
TRACKS = ["North", "South", "East", "West"]


def fixture(folder, titles, tagged=True, multidisc=False):
    folder.mkdir()
    for index, title in enumerate(titles):
        file = folder / f"{index+1:02} - {title}.wav"
        with wave.open(str(file), "wb") as audio:
            audio.setparams((2, 2, 44100, 0, "NONE", "NONE"))
            audio.writeframes(bytes(44100 * 4 * 35))
        if not tagged:
            continue
        tags = {"TIT2": title, "TPE1": ARTIST, "TPE2": ARTIST, "TALB": ALBUM,
                "TRCK": str(index % 2 + 1 if multidisc else index + 1),
                "TPOS": str(index // 2 + 1 if multidisc else 1)}
        frames = b""
        for name, text in tags.items():
            payload = b"\0" + text.encode("ascii")
            frames += name.encode() + struct.pack(">Ixx", len(payload)) + payload
        size = bytes((len(frames) >> shift) & 127 for shift in (21, 14, 7, 0))
        tag = b"ID3\x03\0\0" + size + frames
        with file.open("r+b") as stream:
            stream.seek(0, 2)
            stream.write(b"id3 " + struct.pack("<I", len(tag)) + tag + bytes(len(tag) % 2))
            length = stream.tell()
            stream.seek(4)
            stream.write(struct.pack("<I", length - 8))


def seed(root, editions=False):
    # Only a fresh lab database, while the service is stopped. No remote metadata.
    music = root / "music"
    music.mkdir()
    with closing(sqlite3.connect(root / "lidarr.db")) as db, db:
        def insert(table, **values):
            marks = ",".join("?" for _ in values)
            db.execute(f"INSERT INTO {table} ({','.join(values)}) VALUES ({marks})",
                       list(values.values()))

        insert("Config", Key="allowfingerprinting", Value="Never")
        insert("RootFolders", Id=1, Path=str(music), Name="Lab", DefaultQualityProfileId=1,
               DefaultMetadataProfileId=1, DefaultTags="[]")
        insert("ArtistMetadata", Id=1, Name=ARTIST, ForeignArtistId=str(uuid.uuid4()),
               Status=0, Images="[]", Links="[]", Aliases="[]", Genres="[]")
        insert("Artists", Id=1, ArtistMetadataId=1, Path=str(music / ARTIST), Monitored=0,
               QualityProfileId=1, MetadataProfileId=1, CleanName="testensemble",
               SortName=ARTIST, Tags="[]", MonitorNewItems=0)
        insert("Albums", Id=1, ArtistMetadataId=1, ForeignAlbumId=str(uuid.uuid4()),
               Title=ALBUM, CleanTitle="silenttest", Images="[]", Monitored=0,
               AlbumType="Album", AnyReleaseOk=1, OldForeignAlbumIds="[]", SecondaryTypes="[]")
        catalog = [("Standard", TRACKS)]
        if editions:
            catalog.append(("Deluxe", TRACKS + ["Bonus", "Outro"]))
        for release, (edition, titles) in enumerate(catalog, 1):
            insert("AlbumReleases", Id=release, AlbumId=1, Title=ALBUM,
                   Disambiguation=edition, ForeignReleaseId=str(uuid.uuid4()),
                   Status="Official", Duration=35000 * len(titles), TrackCount=len(titles), Monitored=int(release == 1),
                   Media='[{"mediumNumber":1,"format":"Digital Media"}]', OldForeignReleaseIds="[]")
            for n, title in enumerate(titles, 1):
                insert("Tracks", ForeignTrackId=str(uuid.uuid4()), Title=title, Explicit=0,
                       Duration=35000, MediumNumber=1, AbsoluteTrackNumber=n, TrackNumber=str(n),
                       ForeignRecordingId=str(uuid.uuid4()), AlbumReleaseId=release, ArtistMetadataId=1,
                       TrackFileId=0)


@contextmanager
def server(root, command, *, queue_lab=False, request_lab=False):
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        port = sock.getsockname()[1]
    key = secrets.token_hex(16)
    (root / "config.xml").write_text(
        f"<Config><BindAddress>127.0.0.1</BindAddress><Port>{port}</Port><ApiKey>{key}</ApiKey>"
        "<LaunchBrowser>False</LaunchBrowser><AuthenticationMethod>Forms</AuthenticationMethod>"
        "<AnalyticsEnabled>False</AnalyticsEnabled><UpdateAutomatically>False</UpdateAutomatically></Config>")
    def get(route, *, lab_files=None, send=None, **params):
        url = f"/api/v1/{route}?" + urllib.parse.urlencode(params)
        connection = http.client.HTTPConnection("127.0.0.1", port, timeout=15)
        try:
            if request_lab and send is not None:
                if route not in {"artist", "album/monitor", "command"}:
                    raise ValueError("Unexpected request lab route")
                if route == "command" and send.get("name") != "AlbumSearch":
                    raise ValueError("Unexpected request lab command")
                method = "PUT" if route == "album/monitor" else "POST"
                connection.request(method, url, json.dumps(send),
                                   {"X-Api-Key": key, "Content-Type": "application/json"})
            elif queue_lab and route == "command":
                payload = {"name": "RefreshMonitoredDownloads"}
                if lab_files:
                    payload = dict(name="ManualImport", files=lab_files, importMode="copy",
                                   replaceExistingFiles=False)
                connection.request("POST", url, json.dumps(payload),
                                   {"X-Api-Key": key, "Content-Type": "application/json"})
            else:
                connection.request("GET", url, headers={"X-Api-Key": key})
            res = connection.getresponse()
            if res.status not in (200, 201, 202):
                raise RuntimeError(f"Unexpected HTTP status {res.status} on {route}")
            data = res.read(2_000_001)
            if len(data) > 2_000_000:
                raise ValueError("Oversized lab response")
            return json.loads(data)
        finally:
            connection.close()

    process = subprocess.Popen([*command, "-nobrowser", f"-data={root}"], cwd=root,
                               env={"HOME": str(root), "TMPDIR": str(root), "PATH": "/usr/bin:/bin"},
                               stdout=subprocess.DEVNULL, stderr=subprocess.STDOUT)
    try:
        for _ in range(120):
            if process.poll() is not None:
                raise RuntimeError("Lidarr exited during startup")
            try:
                status = get("system/status")
                break
            except OSError:
                time.sleep(.25)
        else:
            raise TimeoutError("Lidarr did not start")
        if status["version"] != VERSION or Path(status["appData"]).resolve() != root:
            raise RuntimeError("Unexpected version or storage")
        yield get
    finally:
        process.terminate()
        try:
            process.wait(timeout=8)
        except subprocess.TimeoutExpired:
            process.kill()
            process.wait()
            raise


def run(root, command):
    with server(root, command) as get:
        if get("queue")["totalRecords"] or get("manualimport", downloadId="unknown"):
            raise RuntimeError("Unexpected lab data")
        print(VERSION, "empty queue and unknown download verified")
    seed(root)
    with server(root, command) as get:
        if get("manualimport", folder=root / "absent"):
            raise RuntimeError("Unexpected missing path response")
        denied = root / "unreadable"
        fixture(denied, TRACKS)
        denied.chmod(0)
        try:
            if os.access(denied, os.R_OK | os.X_OK):
                raise RuntimeError("Permission test needs an unprivileged user")
            if get("manualimport", folder=denied, replaceExistingFiles="false"):
                raise RuntimeError("Unexpected inaccessible path response")
            print("inaccessible and missing paths both returned empty previews")
        finally:
            denied.chmod(0o700)
        for name, tracks in [("control", TRACKS), ("extra", TRACKS + ["Bonus", "Outro"]),
                             ("missing", TRACKS[:3]), ("two-discs", TRACKS), ("untagged", TRACKS[:1])]:
            folder = root / name
            fixture(folder, tracks, name != "untagged", name == "two-discs")
            items = get("manualimport", folder=folder, replaceExistingFiles="false")
            probe = Path(__file__).with_name("probe.mts")
            output = subprocess.check_output(["node", probe, "--lab-files"],
                                             input=json.dumps(items).encode())
            result = json.loads(output)
            expected = {
                "control": (4, 4, 0, "none"),
                "extra": (6, 4, 2, "unmatched"),
                "missing": (3, 3, 0, "missing"),
                "two-discs": (4, 4, 0, "none"),
                "untagged": (1, 0, 1, "metadata"),
            }
            actual = tuple(result[k] for k in ("files", "mappedTracks", "unmappedFiles", "finding"))
            if actual != expected[name] or result["rejected"] != (actual[3] != "none"):
                raise RuntimeError(f"Unexpected result for {name}: {actual}")
            print(name, actual)
        if any((root / "music").rglob("*.wav")):
            raise RuntimeError("Unexpected file import")


if __name__ == "__main__":
    if len(sys.argv) not in (2, 3):
        sys.exit("Usage: python3 lab.py [DOTNET] LIDARR_EXECUTABLE_OR_DLL")
    os.umask(0o077)
    with tempfile.TemporaryDirectory(prefix="lidseerr-") as temp:
        run(Path(temp).resolve(), [str(Path(p).resolve(strict=True)) for p in sys.argv[1:]])
