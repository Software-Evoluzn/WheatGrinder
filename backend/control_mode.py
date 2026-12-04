"""Har device ka control mode: "dwin" | "app" | "both" | None (abhi chuna nahi)."""
import json
import os
import time

from extensions import socketio

VALID_MODES = ("dwin", "app", "both")
APP_CMD_TTL = 60
STORE = os.path.join(os.path.dirname(os.path.abspath(__file__)), "control_modes.json")


def _load():
    try:
        with open(STORE) as f:
            return json.load(f)
    except (OSError, ValueError):
        return {}


_modes = _load()  # server restart ke baad bhi mode yaad rahe
_pending = set()  # jin devices par user ka jawab baaki hai
_app_cmd_at = {}  # { sn: jab machine ne app ka selfCleaningProcess receive kiya }


def _save():
    try:
        with open(STORE, "w") as f:
            json.dump(_modes, f)
    except OSError as e:
        print(f"[control_mode] save failed: {e}")


def state(sn, serial):
    return {"serial_number": serial, "mode": _modes.get(sn), "pending": sn in _pending}


def is_dwin(sn):
    return _modes.get(sn) == "dwin"


def is_pending(sn):
    return sn in _pending


def set_mode(sn, serial, mode):
    _pending.discard(sn)
    if mode:
        _modes[sn] = mode
    else:
        _modes.pop(sn, None)
    _save()
    socketio.emit("control_mode_update", state(sn, serial))


def reset(sn, serial):
    _app_cmd_at.pop(sn, None)
    if sn in _modes or sn in _pending:
        set_mode(sn, serial, None)


def mark_app_command(sn):
    _app_cmd_at[sn] = time.time()


def needs_choice(sn):
    if _modes.get(sn):
        return False
    return time.time() - _app_cmd_at.get(sn, 0) > APP_CMD_TTL


def request_choice(sn, serial):
    _pending.add(sn)
    socketio.emit("control_choice_request", {"serial_number": serial})