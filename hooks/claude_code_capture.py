#!/usr/bin/env python3
"""mnemo capture hook for Claude Code.

Runs on the Stop and SessionEnd hooks. It reads the new part of the session transcript (your messages and Claude's
replies; no tool output, no thinking), strips obvious secrets, and sends it to your mnemo backend, which decides
what is worth remembering and turns it into review questions. It returns immediately: the upload happens in a
detached child process, so Claude Code never waits on it.

Config (first found wins): MNEMO_URL / MNEMO_KEY env vars, or ~/.mnemo/config.json {"url": ..., "key": ...}.
Set MNEMO_CAPTURE=off (or create ~/.mnemo/off) to pause capture. Stdlib only.
"""

import json
import os
import re
import sys
import urllib.request
from pathlib import Path

HOME = Path.home() / ".mnemo"
STATE = HOME / "capture-state.json"
MIN_CHARS_ON_STOP = 4000  # wait for enough conversation before sending mid-session
MIN_CHARS_ON_END = 600
MAX_CHARS = 100_000

SECRET = re.compile(
    r"(sk-[A-Za-z0-9_-]{16,}|sk-ant-[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9]{20,}|xox[abpr]-[A-Za-z0-9-]{10,}"
    r"|AKIA[0-9A-Z]{16}|mn_[A-Za-z0-9_-]{20,}|Bearer\s+[A-Za-z0-9._-]{16,}|-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----"
    r"|(?i:(?:api[_-]?key|secret|password|token)\s*[:=]\s*['\"]?[^\s'\"]{8,}))"
)


def config() -> tuple[str, str] | None:
    url, key = os.environ.get("MNEMO_URL"), os.environ.get("MNEMO_KEY")
    if not (url and key):
        try:
            data = json.loads((HOME / "config.json").read_text())
            url, key = url or data.get("url"), key or data.get("key")
        except (OSError, ValueError):
            pass
    return (url.rstrip("/"), key) if url and key else None


def text_of(content) -> str:
    if isinstance(content, str):
        return content
    if isinstance(content, list):
        return "\n".join(b.get("text", "") for b in content if isinstance(b, dict) and b.get("type") == "text")
    return ""


def read_new(path: Path, start: int) -> tuple[str, int]:
    lines = path.read_text(errors="replace").splitlines()
    parts = []
    for raw in lines[start:]:
        try:
            entry = json.loads(raw)
        except ValueError:
            continue
        if entry.get("isSidechain") or entry.get("isMeta") or entry.get("type") not in ("user", "assistant"):
            continue
        text = text_of((entry.get("message") or {}).get("content")).strip()
        if not text or text.startswith("<command-") or text.startswith("<local-command"):
            continue
        parts.append(f"{'User' if entry['type'] == 'user' else 'Assistant'}: {text}")
    return "\n\n".join(parts), len(lines)


def main() -> None:
    if os.environ.get("MNEMO_CAPTURE", "").lower() == "off" or (HOME / "off").exists():
        return
    cfg = config()
    try:
        event = json.load(sys.stdin)
    except ValueError:
        return
    if not cfg or not event.get("transcript_path") or not event.get("session_id"):
        return
    path = Path(event["transcript_path"]).expanduser()
    if not path.exists():
        return
    session = event["session_id"]
    try:
        state = json.loads(STATE.read_text())
    except (OSError, ValueError):
        state = {}
    start = int(state.get(session, 0))
    chunk, end = read_new(path, start)
    ending = event.get("hook_event_name") == "SessionEnd"
    if len(chunk) < (MIN_CHARS_ON_END if ending else MIN_CHARS_ON_STOP):
        return
    chunk = SECRET.sub("[redacted]", chunk)[-MAX_CHARS:]
    state[session] = end
    HOME.mkdir(exist_ok=True)
    STATE.write_text(json.dumps(dict(list(state.items())[-200:])))

    body = json.dumps({
        "source": "claude-code", "session_key": session, "event_id": f"{start}-{end}",
        "project": Path(event.get("cwd") or "").name, "transcript": chunk,
    }).encode()
    # Detach so Claude Code doesn't wait on the network.
    if os.fork():
        return
    os.setsid()
    url, key = cfg
    req = urllib.request.Request(f"{url}/capture", data=body, method="POST", headers={"Content-Type": "application/json", "Authorization": f"Bearer {key}"})
    try:
        urllib.request.urlopen(req, timeout=20).read()
    except Exception:
        # Not sent: rewind so the next run retries this part.
        try:
            s = json.loads(STATE.read_text())
            s[session] = start
            STATE.write_text(json.dumps(s))
        except (OSError, ValueError):
            pass


if __name__ == "__main__":
    main()
