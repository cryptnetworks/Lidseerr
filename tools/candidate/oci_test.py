"""Exercise OCI verification with disposable, locally generated archives."""
from contextlib import redirect_stdout
import hashlib
import io
import json
from pathlib import Path
import tarfile
import tempfile
import unittest

from .oci import derive
from .release import combine


REVISION = "a" * 40


def fixture(archive, *, arch="amd64", platform_os="linux", config_arch=None,
            user="65532:65532", nested=False, omit=None, tamper=None,
            wrong_reference=False, wrong_subject=False, empty=None):
    records = {}
    originals = {}

    def blob(name, value):
        data = value if isinstance(value, bytes) else json.dumps(value).encode()
        originals[name] = data
        digest = hashlib.sha256(data).hexdigest()
        records["blobs/sha256/" + digest] = (
            bytes([data[0] ^ 1]) + data[1:] if name == tamper else data
        )
        return {"digest": "sha256:" + digest, "size": len(data)}

    config = blob("config", {
        "architecture": config_arch or arch, "os": "linux",
        "config": {"User": user, "Labels": {"org.opencontainers.image.revision": REVISION}},
    })
    image = blob("manifest", {"config": config, "layers": [blob("layer", b"opaque layer")]})
    image["platform"] = {"os": platform_os, "architecture": arch}
    layers = []
    for name, kind, predicate in [
        ("sbom", "https://spdx.dev/Document", {"packages": [{"name": "fixture"}]}),
        ("provenance", "https://slsa.dev/provenance/v1", {"buildDefinition": {"buildType": "fixture"}}),
    ]:
        if name == omit:
            continue
        layers.append(blob(name, {
            "subject": [{"digest": {"sha256": "0" * 64 if wrong_subject else image["digest"][7:]}}],
            "predicateType": kind, "predicate": {} if name == empty else predicate,
        }))
    evidence = blob("attestation", {"config": blob("metadata", {}), "layers": layers})
    evidence["platform"] = {"architecture": "unknown", "os": "unknown"}
    evidence["annotations"] = {
        "vnd.docker.reference.type": "attestation-manifest",
        "vnd.docker.reference.digest": config["digest"] if wrong_reference else image["digest"]
    }
    index = {"manifests": [image, evidence]}
    if nested:
        index = {"manifests": [blob("index", index)]}
    records["index.json"] = json.dumps(index).encode()
    with tarfile.open(archive, "w") as source:
        for path, data in records.items():
            member = tarfile.TarInfo(path)
            member.size = len(data)
            source.addfile(member, io.BytesIO(data))
    return originals


class CandidateArchiveTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.archive = Path(temp.name) / "image.tar"
        self.output = Path(temp.name) / "candidate"
        self.output.mkdir()

    def test_valid_direct_and_nested_archives_keep_original_bytes(self):
        for arch, nested in [("amd64", False), ("arm64", True)]:
            with self.subTest(arch=arch):
                data = fixture(self.archive, arch=arch, nested=nested)
                derive(self.archive, arch, REVISION, self.output)
                for name in ("manifest", "sbom", "provenance"):
                    self.assertEqual((self.output / (name + ".json")).read_bytes(), data[name])
                for path, name in [("digest", "manifest"), ("config", "config")]:
                    expected = "sha256:" + hashlib.sha256(data[name]).hexdigest()
                    self.assertEqual((self.output / (path + ".txt")).read_text().strip(), expected)
                with tarfile.open(self.output.parent / "runtime.tar") as runtime:
                    self.assertEqual(runtime.extractfile("config.json").read(), data["config"])
                    self.assertEqual(runtime.extractfile("layer-0.tar").read(), data["layer"])
                    self.assertEqual(json.load(runtime.extractfile("manifest.json")), [{
                        "Config": "config.json", "RepoTags": ["lidseerr:smoke"], "Layers": ["layer-0.tar"]
                    }])

    def reject(self, reason, *, revision=REVISION, **options):
        fixture(self.archive, **options)
        with self.assertRaisesRegex(ValueError, reason), redirect_stdout(io.StringIO()):
            derive(self.archive, "amd64", revision, self.output)

    def test_tampering_at_each_level(self):
        for name in ("index", "manifest", "config", "layer", "attestation", "metadata", "sbom", "provenance"):
            with self.subTest(blob=name):
                self.reject("Corrupt OCI blob", nested=True, tamper=name)

    def test_two_platform_release_carries_exact_images_and_bound_evidence(self):
        images = []
        for arch in ("amd64", "arm64"):
            directory = self.output / f"candidate-{REVISION}-{arch}"
            directory.mkdir()
            source = directory / "candidate.tar"
            fixture(source, arch=arch, nested=True)
            derive(source, arch, REVISION, directory)
            images.append((directory / "digest.txt").read_text().strip())
        target = self.output / "release"
        combine(self.output, REVISION, target, "v0.1.0")
        raw = (target / "assets/index.json").read_bytes()
        entries = json.loads(raw)["manifests"]
        self.assertEqual(images, [entry["digest"] for entry in entries[:2]])
        self.assertEqual(images, [entry["annotations"]["vnd.docker.reference.digest"]
                                  for entry in entries[2:]])
        self.assertEqual((target / "assets/digest.txt").read_text().strip(),
                         "sha256:" + hashlib.sha256(raw).hexdigest())
        for i, arch in enumerate(("amd64", "arm64")):
            with tarfile.open(target / f"assets/lidseerr-v0.1.0-linux-{arch}.tar") as archive:
                self.assertEqual(json.load(archive.extractfile("manifest.json"))[0]["RepoTags"],
                                 [f"lidseerr:v0.1.0-{arch}"])
                self.assertEqual(json.load(archive.extractfile("config.json"))["architecture"], arch)
            self.assertEqual(entries[i]["platform"]["architecture"], arch)
        (directory / "sbom.json").write_text("unrelated")
        with self.assertRaisesRegex(ValueError, "Candidate record differs"):
            combine(self.output, REVISION, self.output / "swapped", "v0.1.0")

    def test_missing_empty_or_unrelated_evidence(self):
        for name in ("sbom", "provenance"):
            with self.subTest(evidence=name):
                self.reject("Missing provenance or SBOM", omit=name)
                self.reject("Missing or unrecognized evidence", empty=name)
        self.reject("Unrelated attestation", wrong_reference=True)
        self.reject("Unbound subject", wrong_subject=True)

    def test_wrong_platform_revision_or_privileges(self):
        fixture(self.archive, arch="arm64")
        with self.assertRaises(ValueError):
            derive(self.archive, "amd64", REVISION, self.output)
        self.reject("Unexpected image OS", platform_os="windows")
        self.reject("Candidate configuration mismatch", config_arch="arm64")
        self.reject("Candidate configuration mismatch", revision="b" * 40)
        self.reject("Candidate configuration mismatch", user="0:0")
