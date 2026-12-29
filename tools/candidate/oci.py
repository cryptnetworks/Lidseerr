"""Verify one native BuildKit OCI export and derive a loadable archive without rebuilding."""
import hashlib
import io
import json
from pathlib import Path
import re
import sys
import tarfile


def require(condition, reason):
    if not condition:
        raise ValueError(reason)


def derive(archive, arch, revision, output, *, blobs=None, tag="lidseerr:smoke"):
    require(arch in ("amd64", "arm64") and re.fullmatch(r"[a-f0-9]{40}", revision),
            "Invalid target")
    with tarfile.open(archive, "r:") as source:
        def read(name, limit):
            member = source.getmember(name)
            require(member.isfile() and 0 < member.size <= limit, "Invalid OCI record")
            return source.extractfile(member).read()

        def blob(descriptor):
            digest = descriptor["digest"]
            require(re.fullmatch("sha256:[0-9a-f]{64}", digest), "Invalid digest")
            value = read("blobs/sha256/" + digest[7:], 512 * 1024**2)
            require(len(value) == descriptor["size"] and
                    hashlib.sha256(value).hexdigest() == digest[7:], "Corrupt OCI blob")
            if blobs is not None:
                (blobs / digest[7:]).write_bytes(value)
            return value

        index = read("index.json", 1024 * 1024)
        manifests = json.loads(index)["manifests"]
        if len(manifests) == 1:
            index = blob(manifests[0])
            manifests = json.loads(index)["manifests"]
        image, = (m for m in manifests if m.get("platform", {}).get("architecture") == arch)
        require(image["platform"]["os"] == "linux", "Unexpected image OS")
        raw = blob(image)
        manifest = json.loads(raw)
        config = blob(manifest["config"])
        settings = json.loads(config)
        require(settings["architecture"] == arch and settings["os"] == "linux"
                and settings["config"]["User"] == "65532:65532"
                and settings["config"]["Labels"]["org.opencontainers.image.revision"] == revision,
                "Candidate configuration mismatch")
        evidence = set()
        for item in manifests:
            if item == image:
                continue
            require(item.get("annotations", {}).get("vnd.docker.reference.digest") == image["digest"],
                    "Unrelated attestation")
            attestation = json.loads(blob(item))
            blob(attestation["config"])
            for layer in attestation["layers"]:
                data = blob(layer)
                statement = json.loads(data)
                require(any(s["digest"].get("sha256") == image["digest"][7:]
                            for s in statement["subject"]), "Unbound subject")
                kind = statement["predicateType"]
                predicate = statement["predicate"]
                if kind == "https://spdx.dev/Document" and predicate.get("packages"):
                    name = "sbom"
                elif kind.startswith("https://slsa.dev/provenance/") and (
                        predicate.get("buildDefinition") or predicate.get("buildType")):
                    name = "provenance"
                else:
                    raise ValueError("Missing or unrecognized evidence")
                evidence.add(name)
                (output / (name + ".json")).write_bytes(data)
        require(evidence == {"sbom", "provenance"}, "Missing provenance or SBOM")
        (output / "index.json").write_bytes(index)
        (output / "manifest.json").write_bytes(raw)
        (output / "digest.txt").write_text(image["digest"] + "\n")
        (output / "config.txt").write_text(manifest["config"]["digest"] + "\n")
        # Docker archive retains the exact compressed blobs and config from the OCI image.
        with tarfile.open(output.parent / "runtime.tar", "w") as runtime:
            def add(name, data):
                info = tarfile.TarInfo(name)
                info.size = len(data)
                runtime.addfile(info, io.BytesIO(data))
            add("config.json", config)
            layers = []
            for pos, layer in enumerate(manifest["layers"]):
                name = f"layer-{pos}.tar"
                add(name, blob(layer))
                layers.append(name)
            add("manifest.json", json.dumps([dict(Config="config.json",
                RepoTags=[tag], Layers=layers)]).encode())
        print("Verified", revision, arch, image["digest"])


if __name__ == "__main__":
    derive(Path(sys.argv[1]), sys.argv[2], sys.argv[3], Path(sys.argv[4]))
