"""Join two verified BuildKit exports. Keep native manifests and attestations byte-identical."""
import hashlib
import json
from pathlib import Path
import sys

from tools.candidate.oci import derive, require


def combine(source, revision, root, version):
    layout = root / "layout"
    blobs = layout / "blobs" / "sha256"
    blobs.mkdir(parents=True)
    evidence = root / "evidence"
    assets = root / "assets"
    assets.mkdir()
    images, attestations = [], []
    for arch in ("amd64", "arm64"):
        candidate = source / f"candidate-{revision}-{arch}"
        output = evidence / arch
        output.mkdir(parents=True)
        derive(candidate / "candidate.tar", arch, revision, output,
               blobs=blobs, tag=f"lidseerr:{version}-{arch}")
        for file in output.iterdir():
            require(file.read_bytes() == (candidate / file.name).read_bytes(),
                    "Candidate record differs from archive")
        index = json.loads((output / "index.json").read_bytes())
        digest = (output / "digest.txt").read_text().strip()
        native, = (m for m in index["manifests"] if m["digest"] == digest)
        others = [m for m in index["manifests"] if m["digest"] != digest]
        require(all(m["platform"]["architecture"] == "unknown" and
                    m["annotations"]["vnd.docker.reference.type"] == "attestation-manifest"
                    for m in others), "Unexpected platform in attestations")
        images.append(native)
        attestations.extend(others)
        (evidence / "runtime.tar").rename(assets / f"lidseerr-{version}-linux-{arch}.tar")

    def encode(obj):
        return json.dumps(obj, sort_keys=True, separators=(",", ":")).encode()

    media = "application/vnd.oci.image.index.v1+json"
    index = encode({
        "schemaVersion": 2, "mediaType": media, "manifests": images + attestations,
        "annotations": {
            "org.opencontainers.image.source": "https://github.com/cryptnetworks/Lidseerr",
            "org.opencontainers.image.revision": revision,
            "org.opencontainers.image.version": version,
        },
    })
    digest = hashlib.sha256(index).hexdigest()
    (assets / "index.json").write_bytes(index)
    (blobs / digest).write_bytes(index)
    (layout / "oci-layout").write_text('{"imageLayoutVersion":"1.0.0"}')
    (layout / "index.json").write_bytes(encode({
        "schemaVersion": 2, "mediaType": media, "manifests": [{
            "mediaType": media, "size": len(index), "digest": "sha256:" + digest,
            "annotations": {"org.opencontainers.image.ref.name": version},
        }],
    }))
    (assets / "digest.txt").write_text("sha256:" + digest + "\n")
    print("Combined", version, "sha256:" + digest)


if __name__ == "__main__":
    source, revision, root = sys.argv[1:]
    version = "v" + json.loads(Path("package.json").read_text())["version"]
    combine(Path(source), revision, Path(root), version)
