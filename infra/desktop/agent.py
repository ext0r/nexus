"""Claude's desktop agent: runs one computer-use action (computer_toolset_20260801 member names) on this display.

POST /action {"name": "...", "input": {...}} with "Authorization: Bearer <AGENT_TOKEN>".
Answers {"text": "..."} or, for screenshot and zoom, {"image": "<base64 JPEG>"}; a refused action is a 400 {"error"}.
Every value is checked and passed to xdotool/ImageMagick as separate arguments, never through a shell.
"""

import base64
import hmac
import json
import os
import re
import subprocess
import sys
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

WIDTH, HEIGHT = 1280, 800
TOKEN = os.environ.get("AGENT_TOKEN", "")
if len(TOKEN) < 24:
    sys.exit("AGENT_TOKEN (24+ characters) is required")

MODIFIERS = {"shift": "shift", "ctrl": "ctrl", "control": "ctrl", "alt": "alt", "super": "super", "cmd": "super", "win": "super", "meta": "super"}
KEY_NAMES = {
    "enter": "Return", "return": "Return", "esc": "Escape", "escape": "Escape", "backspace": "BackSpace", "tab": "Tab",
    "space": "space", "delete": "Delete", "del": "Delete", "pageup": "Page_Up", "page_up": "Page_Up", "pagedown": "Page_Down",
    "page_down": "Page_Down", "home": "Home", "end": "End", "up": "Up", "down": "Down", "left": "Left", "right": "Right",
    "insert": "Insert",
}
KEY_PART = re.compile(r"^[A-Za-z0-9_]{1,24}$|^[-=\[\];',./`\\]$")
BUTTONS = {"left_click": 1, "middle_click": 2, "right_click": 3, "double_click": 1, "triple_click": 1}
CLICKS = {"double_click": 2, "triple_click": 3}
SCROLL = {"up": 4, "down": 5, "left": 6, "right": 7}


class Refused(Exception):
    pass


def xdo(*args):
    subprocess.run(["xdotool", *[str(a) for a in args]], check=True, timeout=30, capture_output=True)


def point(value, name="coordinate"):
    if not (isinstance(value, list) and len(value) == 2 and all(isinstance(v, (int, float)) for v in value)):
        raise Refused(f"{name} must be [x, y]")
    x, y = int(round(value[0])), int(round(value[1]))
    if not (0 <= x < WIDTH and 0 <= y < HEIGHT):
        raise Refused(f"{name} ({x}, {y}) is outside the {WIDTH}x{HEIGHT} screen")
    return x, y


def combo(text, allow_empty=False):
    """'ctrl+shift+t' -> ['ctrl', 'shift', 't'] in xdotool's names; each part checked."""
    if text in (None, "") and allow_empty:
        return []
    if not isinstance(text, str) or not 0 < len(text) <= 60:
        raise Refused("a key or key combination is required")
    parts = []
    for raw in text.split("+") if text != "+" else ["plus"]:
        part = raw.strip()
        low = part.lower()
        name = MODIFIERS.get(low) or KEY_NAMES.get(low) or part
        if not KEY_PART.match(name):
            raise Refused(f"unknown key {part!r}")
        parts.append(name)
    return parts


def modifiers(text):
    mods = combo(text, allow_empty=True)
    if any(m not in MODIFIERS.values() for m in mods):
        raise Refused("modifiers are shift, ctrl, alt or super")
    return mods


def capture(crop=None):
    args = ["import", "-window", "root"]
    if crop:
        x0, y0, x1, y1 = crop
        args += ["-crop", f"{x1 - x0}x{y1 - y0}+{x0}+{y0}", "+repage", "-resize", f"{WIDTH}x{HEIGHT}"]
    out = subprocess.run([*args, "-quality", "75", "jpg:-"], check=True, timeout=30, capture_output=True).stdout
    return base64.b64encode(out).decode("ascii")


def duration(value, cap=30):
    if not isinstance(value, (int, float)) or value < 0:
        raise Refused("duration must be a number of seconds")
    return min(float(value), cap)  # one action never holds the desktop longer than this


def run(name, inp):
    if not isinstance(inp, dict):
        raise Refused("input must be an object")
    if name == "screenshot":
        return {"image": capture()}
    if name == "zoom":
        r = inp.get("region")
        if not (isinstance(r, list) and len(r) == 4):
            raise Refused("region must be [x0, y0, x1, y1]")
        x0, y0 = point(r[:2], "region start")
        x1, y1 = int(round(r[2])), int(round(r[3]))
        if not (x0 < x1 <= WIDTH and y0 < y1 <= HEIGHT):
            raise Refused("region must be inside the screen, with x1 > x0 and y1 > y0")
        return {"image": capture((x0, y0, x1, y1))}
    if name in BUTTONS:
        mods = modifiers(inp.get("text"))
        if inp.get("coordinate") is not None:
            xdo("mousemove", *point(inp["coordinate"]))
        for m in mods:
            xdo("keydown", m)
        try:
            xdo("click", "--repeat", CLICKS.get(name, 1), "--delay", 80, BUTTONS[name])
        finally:
            for m in reversed(mods):
                xdo("keyup", m)
        return {"text": "OK"}
    if name == "left_click_drag":
        mods = modifiers(inp.get("text"))
        start, end = point(inp.get("start_coordinate"), "start_coordinate"), point(inp.get("coordinate"))
        for m in mods:
            xdo("keydown", m)
        try:
            xdo("mousemove", *start)
            xdo("mousedown", 1)
            xdo("mousemove", "--sync", *end)
            xdo("mouseup", 1)
        finally:
            for m in reversed(mods):
                xdo("keyup", m)
        return {"text": "OK"}
    if name == "mouse_move":
        xdo("mousemove", *point(inp.get("coordinate")))
        return {"text": "OK"}
    if name == "left_mouse_down":
        xdo("mousedown", 1)
        return {"text": "OK"}
    if name == "left_mouse_up":
        xdo("mouseup", 1)
        return {"text": "OK"}
    if name == "cursor_position":
        out = subprocess.run(["xdotool", "getmouselocation", "--shell"], check=True, timeout=10, capture_output=True, text=True).stdout
        pos = dict(line.split("=", 1) for line in out.split() if "=" in line)
        return {"text": f"X={pos.get('X')}, Y={pos.get('Y')}"}
    if name == "scroll":
        direction = inp.get("scroll_direction")
        if direction not in SCROLL:
            raise Refused("scroll_direction is up, down, left or right")
        amount = inp.get("scroll_amount", 3)
        if not isinstance(amount, int) or not 1 <= amount <= 50:
            raise Refused("scroll_amount is 1 to 50")
        mods = modifiers(inp.get("text"))
        if inp.get("coordinate") is not None:
            xdo("mousemove", *point(inp["coordinate"]))
        for m in mods:
            xdo("keydown", m)
        try:
            xdo("click", "--repeat", amount, "--delay", 40, SCROLL[direction])
        finally:
            for m in reversed(mods):
                xdo("keyup", m)
        return {"text": "OK"}
    if name == "type":
        text = inp.get("text")
        if not isinstance(text, str) or not 0 < len(text) <= 5000:
            raise Refused("text (1 to 5000 characters) is required")
        xdo("type", "--delay", 12, "--", text)
        return {"text": "OK"}
    if name == "key":
        keys = combo(inp.get("text"))
        repeat = inp.get("repeat", 1)
        if not isinstance(repeat, int) or not 1 <= repeat <= 100:
            raise Refused("repeat is 1 to 100")
        xdo("key", "--repeat", repeat, "--delay", 40, "+".join(keys))
        return {"text": "OK"}
    if name == "hold_key":
        keys = combo(inp.get("text"))
        seconds = duration(inp.get("duration"))
        for k in keys:
            xdo("keydown", k)
        try:
            time.sleep(seconds)
        finally:
            for k in reversed(keys):
                xdo("keyup", k)
        return {"text": "OK"}
    if name == "wait":
        time.sleep(duration(inp.get("duration")))
        return {"text": "OK"}
    raise Refused(f"unknown action {name!r}")


class Handler(BaseHTTPRequestHandler):
    def _send(self, status, body):
        data = json.dumps(body).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):
        self._send(200, {"ok": True}) if self.path == "/health" else self._send(404, {"error": "not found"})

    def do_POST(self):
        auth = self.headers.get("Authorization", "")
        if not hmac.compare_digest(auth.encode(), f"Bearer {TOKEN}".encode()):
            return self._send(401, {"error": "unauthorized"})
        if self.path != "/action":
            return self._send(404, {"error": "not found"})
        length = int(self.headers.get("Content-Length") or 0)
        if not 0 < length <= 64_000:
            return self._send(400, {"error": "body too large or empty"})
        try:
            body = json.loads(self.rfile.read(length))
            self._send(200, run(body.get("name"), body.get("input") or {}))
        except Refused as e:
            self._send(400, {"error": str(e)})
        except (ValueError, AttributeError):
            self._send(400, {"error": "invalid JSON"})
        except subprocess.SubprocessError as e:
            self._send(500, {"error": f"the desktop did not respond ({type(e).__name__})"})

    def log_message(self, *_):  # no request lines (they would carry typed text) in the logs
        pass


if __name__ == "__main__":
    ThreadingHTTPServer(("0.0.0.0", 8000), Handler).serve_forever()
