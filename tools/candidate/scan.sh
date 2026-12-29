#!/usr/bin/env bash
set -euo pipefail
case "$ARCH" in
  amd64) platform=64bit; digest=c9504e6ff8184b91e8e7266c84ad8538f76347f1e5488e07cb083855883cd9a6 ;;
  arm64) platform=ARM64; digest=fd74c0251b136a68532f1cdbe38c3a52c2da1b4f11b0b81f643babfbc36ca595 ;;
  *) exit 1 ;;
esac
cd "$RUNNER_TEMP"
curl --proto '=https' -fsSL --retry 3 "https://github.com/aquasecurity/trivy/releases/download/v0.77.0/trivy_0.77.0_Linux-$platform.tar.gz" -o trivy.tar.gz
echo "$digest  trivy.tar.gz" | sha256sum -c -
tar xzf trivy.tar.gz trivy
./trivy image --input runtime.tar --scanners vuln --format json --output candidate/scan.json --no-progress
jq -er '.Metadata.OS.Family == "alpine" and
  any(.Results[]; .Type == "alpine") and
  any(.Results[]; .Type == "node-pkg")' candidate/scan.json >/dev/null
jq -r '[.Results[].Vulnerabilities[]? | select(.Severity=="HIGH" or .Severity=="CRITICAL")] |
  unique_by(.VulnerabilityID,.PkgName) | .[] | [.VulnerabilityID,.Severity,.PkgName,.InstalledVersion,.FixedVersion] | @tsv' candidate/scan.json | tee candidate/blockers.tsv
test ! -s candidate/blockers.tsv
