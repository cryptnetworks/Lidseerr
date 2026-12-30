"""Exercise first-run and offline recovery in a disposable Compose project."""
import errno
import http.client
import json
import os
import pty
import re
import secrets
import select
import subprocess
import sys
import termios
import time
from urllib.parse import urlsplit

COMPOSE = ["docker", "compose", "--env-file", "/dev/null", "--ansi", "never", "--progress", "quiet"]
LOCAL = "http://127.0.0.1:5056"
PROXY = "https://music.example.test"
phase = "startup"


def check(condition, reason):
    if not condition:
        raise RuntimeError(reason)


def run(*args, stdin=""):
    result = subprocess.run(args, input=stdin, capture_output=True, text=True, timeout=120)
    operation = args[len(COMPOSE)] if args[1] == "compose" else args[1]
    check(result.returncode == 0, "Docker " + operation + " exited " + str(result.returncode))
    return result.stdout.strip()


def terminal(action, password=None):
    # Only send credentials to the terminal after each prompt. Never pass
    # passwords in arguments, environment, logs or temporary files.
    global phase
    phase = action + (" refusal" if password is None else "")
    prompts = ["New administrator password (15–256 characters): ".encode(), b"Confirm password: "]
    args = [*COMPOSE, "run", "--pull", "never", "--rm", "--no-deps",
            "lidseerr", "node", "server/" + action + ".mts", "operator"]
    master, slave = pty.openpty()
    termios.tcsetwinsize(slave, (24, 120))
    output = bytearray()
    count = 0
    deadline = time.monotonic() + 60
    with subprocess.Popen(args, stdin=slave, stdout=slave, stderr=slave) as child:
        os.close(slave)
        try:
            while True:
                remaining = deadline - time.monotonic()
                check(remaining > 0 and select.select([master], [], [], remaining)[0], "terminal timeout")
                try:
                    chunk = os.read(master, 4096)
                except OSError as exc:
                    if exc.errno == errno.EIO:
                        break
                    raise
                if not chunk:
                    break
                output.extend(chunk)
                check(len(output) < 65536, "unexpected terminal output")
                if count < 2 and prompts[count] in output:
                    check(password is not None, "unexpected password prompt")
                    os.write(master, password.encode() + b"\r")
                    count += 1
            code = child.wait(timeout=10)
        finally:
            os.close(master)
            if child.poll() is None:
                child.kill()
    if password is None:
        message = b"Setup failed." if action == "bootstrap" else b"Recovery failed."
        check(code == 1 and count == 0 and message in output, "expected safe refusal")
    else:
        message = b"Administrator created." if action == "bootstrap" else b"Password updated."
        check(password.encode() not in output, "terminal echoed a password")
        check(code == 0 and count == 2 and message in output, "terminal command failed")


def request(path, status=200, *, data=None, cookie="", host=None, source=None):
    origin = os.environ.get("PUBLIC_ORIGIN", LOCAL)
    headers = {"Host": host or urlsplit(origin).netloc}
    if data is not None:
        headers.update({"Content-Type": "application/json", "Origin": source or origin})
    if cookie:
        headers["Cookie"] = cookie
    # Simulate the host proxy over loopback without DNS, TLS termination or
    # redirects. The credentials must never leave this runner.
    connection = http.client.HTTPConnection("127.0.0.1", 5056, timeout=10)
    try:
        connection.request("GET" if data is None else "POST", path,
                           None if data is None else json.dumps(data), headers)
        response = connection.getresponse()
        body = response.read()
        check(response.status == status, path + " returned HTTP " + str(response.status))
        check(response.getheader("X-Content-Type-Options") == "nosniff", "missing nosniff")
        return body, response.getheader("Set-Cookie", "")
    finally:
        connection.close()


def login(password):
    _, header = request("/api/v1/login", data={"username": "operator", "password": password})
    secure = os.environ.get("PUBLIC_ORIGIN") == PROXY
    name = "__Host-lidseerr=" if secure else "lidseerr-dev="
    check(header.startswith(name) and ("; Secure" in header) == secure
          and "; HttpOnly" in header and "; SameSite=Lax" in header, "session cookie policy")
    cookie = header.split(";")[0]
    session = json.loads(request("/api/v1/session", cookie=cookie)[0])
    check(session["user"]["username"] == "operator" and session["user"]["role"] == "admin"
          and session["csrf"], "administrator session")
    request("/api/v1/jobs", cookie=cookie)
    request("/api/v1/logout", 403, data={}, cookie=cookie)
    return cookie


def start():
    run(*COMPOSE, "up", "--detach", "--wait", "--wait-timeout", "90",
        "--force-recreate", "--no-build", "--pull", "never", "lidseerr")
    container = run(*COMPOSE, "ps", "-q", "lidseerr")
    info, = json.loads(run("docker", "inspect", container))
    project = os.environ["COMPOSE_PROJECT_NAME"]
    check(info["Image"] == os.environ["LIDSEERR_IMAGE"], "wrong image")
    check(info["State"]["Health"]["Status"] == "healthy", "container health")
    env = dict(item.split("=", 1) for item in info["Config"]["Env"])
    check(env.get("PUBLIC_ORIGIN") == os.environ.get("PUBLIC_ORIGIN", LOCAL)
          and env.get("LIDSEERR_BIND") == "0.0.0.0"
          and not any(env.get(name) for name in ("LIDARR_URL", "LIDARR_PUBLIC_HTTPS_HOST", "PUBLIC_BACKDROPS", "LIDARR_SUBMISSION_URL")),
          "unexpected integration or origin settings")
    settings = info["HostConfig"]
    check(settings["ReadonlyRootfs"] and settings["Init"] and "ALL" in settings["CapDrop"],
          "container hardening")
    check(settings["PortBindings"] == {"5056/tcp": [{"HostIp": "127.0.0.1", "HostPort": "5056"}]},
          "unexpected port binding")
    check(list(info["NetworkSettings"]["Networks"]) == [project + "_default"], "unexpected network")
    mounts = [m for m in info["Mounts"] if m["Type"] != "tmpfs"]
    check(len(mounts) == 1 and mounts[0]["Type"] == "volume" and mounts[0]["RW"]
          and mounts[0]["Name"] == project + "_data" and mounts[0]["Destination"] == "/data",
          "unexpected storage")
    run(*COMPOSE, "exec", "-T", "lidseerr", "node", "--input-type=module", "-", stdin=r"""
import assert from 'node:assert/strict';
import { readFileSync, statSync } from 'node:fs';
assert.equal(process.getuid(), 65532);
assert.equal(process.getgid(), 65532);
const status = readFileSync('/proc/self/status','utf8');
assert.match(status, /^NoNewPrivs:\s+1$/m);
assert.match(status, /^CapEff:\s+0+$/m);
for (const [name, mode] of [['/data',0o700],['/data/lidseerr.sqlite',0o600]]) {
  const file = statSync(name);
  assert.deepEqual([file.uid,file.gid,file.mode & 0o777], [65532,65532,mode]);
}
const tmp = readFileSync('/proc/mounts','utf8').split('\n').find(s=>s.includes(' /tmp tmpfs '));
for (const flag of ['nodev','nosuid','noexec']) assert(tmp.split(' ')[3].split(',').includes(flag));
""")
    check(json.loads(request("/health")[0]) == {"ok": True}, "host health")
    check(json.loads(request("/ready")[0]) == {"ready": True}, "host readiness")
    check(b'src="/app.js"' in request("/")[0], "initial page")
    for path in ["/app.js", "/style.css", "/style.woff2", "/concert.webp"]:
        check(len(request(path)[0]) > 0, "empty asset " + path)
    check(json.loads(request("/api/v1/session")[0])["setup"] is False, "signup still open")
    request("/api/v1/signup", 400, data={"username": "another", "password": secrets.token_urlsafe(32)})
    request("/api/v1/holds", 401)
    request("/", 403, host="invalid.example")
    request("/api/v1/login", 403, data={}, source="https://invalid.example")
    return container


def main():
    global phase
    check(re.fullmatch(r"lidseerr-ci-[a-f0-9]{32}", os.environ.get("COMPOSE_PROJECT_NAME", ""))
          and re.fullmatch(r"sha256:[a-f0-9]{64}", os.environ.get("LIDSEERR_IMAGE", "")),
          "use the disposable Compose runner")
    original, replacement = secrets.token_urlsafe(32), secrets.token_urlsafe(32)
    terminal("bootstrap", original)
    terminal("bootstrap")
    phase = "first start"
    first = start()
    login(original)
    terminal("recover")
    phase = "recreate"
    check(start() != first, "container was not replaced")
    login(original)
    phase = "HTTPS proxy headers"
    os.environ["PUBLIC_ORIGIN"] = PROXY
    start()
    request("/", 403, host=urlsplit(LOCAL).netloc)
    prior = login(original)
    run(*COMPOSE, "stop", "lidseerr")
    terminal("recover", replacement)
    phase = "recovered sign-in"
    start()
    request("/api/v1/jobs", 401, cookie=prior)
    request("/api/v1/login", 401, data={"username": "operator", "password": original})
    login(replacement)


if __name__ == "__main__":
    try:
        main()
    except Exception as error:
        # Never propagate a traceback with terminal output or response data.
        reason = str(error) if type(error) is RuntimeError else type(error).__name__
        sys.exit("Compose check failed during " + phase + " (" + reason + ")")
