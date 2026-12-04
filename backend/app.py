from flask import Flask, request
from flask_cors import CORS
from flask_socketio import SocketIO, emit
import time

from routes.auth import auth_bp
from routes.products import products_bp
from database import get_cursor, get_db
from routes.grains import grains_bp
from routes.mqtt_routes import mqtt_bp
from mqtt_client import (
    start_mqtt,
    cleaning_done_devices,
    cleaning_progress_devices,
    CLEANING_FLAG_TTL,
    pause_screen_devices,
    PAUSE_FLAG_TTL,
    device_statuses,
    grain_over_devices,
    GRAIN_OVER_FLAG_TTL,
    ready_to_clean_devices,
    READY_TO_CLEAN_TTL,
    start_screen_devices,
    START_FLAG_TTL,
    self_cleaning_progress_devices,
    SELF_CLEANING_TTL,
    cleaning_done_nav_devices,
    CLEANING_DONE_NAV_TTL,
    grain_confirmation_devices,
    GRAIN_CONFIRMATION_TTL,
    get_current_grain,
    milling_pending_devices,
    MILLING_PENDING_TTL,
    previous_grinding_devices,
    PREVIOUS_GRINDING_TTL,
    grain_selection_devices,
    GRAIN_SELECTION_TTL,
)
from init_db import init_schema
from extensions import socketio
import control_mode as cm

app = Flask(__name__)
CORS(app)

socketio.init_app(app, cors_allowed_origins="*", async_mode="threading")

# Register Blueprints first
app.register_blueprint(auth_bp)
app.register_blueprint(products_bp)
app.register_blueprint(grains_bp)
app.register_blueprint(mqtt_bp)


def init_app():
    """Run database initialization and start MQTT once."""
    print("Initializing database....")
    try:
        init_schema()
        print("Database schema initialized successfully")
    except Exception as e:
        print(f"Database initialization failed: {e}")

    print("Starting MQTT connection...")
    mqtt_client = start_mqtt()
    if mqtt_client:
        print("MQTT client started successfully")
    else:
        print("MQTT client failed to start")


@socketio.on("get_device_status")
def get_device_status(data):
    sn = ((data or {}).get("serial_number") or "").strip().lower()
    original_sn = (data or {}).get("serial_number")
    print("sejal want to see the data here : ", sn, original_sn)
    device_info = device_statuses.get(sn)

    if device_info:
        print("sejal come oin device info : ", device_info)
        emit(
            "device_status_update",
            {
                "serial_number": original_sn,
                "status": device_info["status"],
                "raw_status": device_info["raw_status"],
                "timestamp": device_info["timestamp"],
            },
            to=request.sid,
        )
    else:
        # Fallback to Database if not found in memory
        print("sejal fall back to database")
        try:
            cur = get_cursor()
            cur.execute(
                "SELECT is_online FROM product_registrations WHERE LOWER(serial_number) = %s",
                (sn,),
            )
            row = cur.fetchone()

            db_status = "online" if row and row.get("is_online") == 1 else "offline"
            print("sejal database status : ", db_status)

            # Cache in memory
            device_statuses[sn] = {
                "status": db_status,
                "raw_status": db_status,
                "timestamp": time.time(),
            }

            emit(
                "device_status_update",
                {
                    "serial_number": original_sn,
                    "status": db_status,
                    "raw_status": db_status,
                },
                to=request.sid,
            )
        except Exception as e:
            print(f"[Socket] DB status lookup failed: {e}")
            emit(
                "device_status_update",
                {
                    "serial_number": original_sn,
                    "status": "offline",
                    "raw_status": "offline",
                },
                to=request.sid,
            )


@socketio.on("set_control_mode")
def set_control_mode(data):
    original_sn = (data or {}).get("serial_number")
    sn = (original_sn or "").strip().lower()
    mode = (data or {}).get("mode")  # "dwin" | "app" | "both" | None (reset)
    if not sn or mode not in (None,) + cm.VALID_MODES:
        return

    if mode == "dwin":
        # purane flags hata do taaki baad mein replay na ho
        for flags in (
            pause_screen_devices,
            start_screen_devices,
            cleaning_done_devices,
            cleaning_progress_devices,
            grain_over_devices,
            ready_to_clean_devices,
            self_cleaning_progress_devices,
            cleaning_done_nav_devices,
            grain_confirmation_devices,
            milling_pending_devices,
            previous_grinding_devices,
            grain_selection_devices,
        ):
            flags.pop(sn, None)

    cm.set_mode(sn, original_sn, mode)


@socketio.on("check_control_mode")
def check_control_mode(data):
    original_sn = (data or {}).get("serial_number")
    sn = (original_sn or "").strip().lower()
    if not sn:
        return
    emit("control_mode_update", cm.state(sn, original_sn), to=request.sid)
    if cm.is_pending(sn):
        emit("control_choice_request", {"serial_number": original_sn}, to=request.sid)


@app.route("/", methods=["GET"])
def home():
    return {
        "status": "success",
        "message": "Thermo API is running",
    }, 200


@socketio.on("start_pause")
def start_pause(data):
    sn = ((data or {}).get("serial_number") or "").strip().lower()
    if sn:
        pause_screen_devices.pop(sn, None)


@socketio.on("check_pause")
def check_pause(data):
    sn = ((data or {}).get("serial_number") or "").strip().lower()
    ts = pause_screen_devices.get(sn)
    if ts and (time.time() - ts) < PAUSE_FLAG_TTL:
        emit(
            "pause_status_update",
            {"serial_number": sn, "status": "pause_screen"},
            to=request.sid,
        )
    elif ts:
        pause_screen_devices.pop(sn, None)


@socketio.on("check_cleaning")
def check_cleaning(data):
    sn = ((data or {}).get("serial_number") or "").strip().lower()
    if not sn:
        return

    now = time.time()

    # 1. Check if cleaning is already done
    ts = cleaning_done_devices.get(sn)
    if ts and (now - ts) < CLEANING_FLAG_TTL:
        emit(
            "cleaning_status_update",
            {"serial_number": sn, "status": "cleaning_done", "progress": 100},
            to=request.sid,
        )
        return
    elif ts:
        cleaning_done_devices.pop(sn, None)

    # 2. Check if latest cleaning percentage is cached
    prog = cleaning_progress_devices.get(sn)
    if prog and (now - prog["timestamp"]) < CLEANING_FLAG_TTL:
        emit(
            "cleaning_status_update",
            {
                "serial_number": sn,
                "status": "cleaning_progress",
                "progress": prog["progress"],
            },
            to=request.sid,
        )
    elif prog:
        cleaning_progress_devices.pop(sn, None)


@socketio.on("start_cleaning")
def start_cleaning(data):
    sn = ((data or {}).get("serial_number") or "").strip().lower()
    if sn:
        cleaning_done_devices.pop(sn, None)
        cleaning_progress_devices.pop(sn, None)


@socketio.on("check_grain_over")
def check_grain_over(data):
    sn = ((data or {}).get("serial_number") or "").strip().lower()
    ts = grain_over_devices.get(sn)

    if ts and (time.time() - ts) < GRAIN_OVER_FLAG_TTL:
        emit(
            "grain_over_alert",
            {
                "serial_number": sn,
                "status": "grain_over",
                "title": "Grain Over!",
                "message": "Grain Over! Load more grain or switch off the machine",
            },
            to=request.sid,
        )
    elif ts:
        grain_over_devices.pop(sn, None)


@socketio.on("clear_grain_over")
def clear_grain_over(data):
    sn = ((data or {}).get("serial_number") or "").strip().lower()
    if sn:
        grain_over_devices.pop(sn, None)


@socketio.on("check_ready_to_clean")
def check_ready_to_clean(data):
    sn = ((data or {}).get("serial_number") or "").strip().lower()
    ts = ready_to_clean_devices.get(sn)
    if ts and (time.time() - ts) < READY_TO_CLEAN_TTL:
        emit(
            "ready_to_clean_update",
            {"serial_number": sn, "status": "ready_to_clean"},
            to=request.sid,
        )
    elif ts:
        ready_to_clean_devices.pop(sn, None)


@socketio.on("clear_ready_to_clean")
def clear_ready_to_clean(data):
    sn = ((data or {}).get("serial_number") or "").strip().lower()
    if sn:
        ready_to_clean_devices.pop(sn, None)


@socketio.on("start_start")
def start_start(data):
    sn = ((data or {}).get("serial_number") or "").strip().lower()
    if sn:
        start_screen_devices.pop(sn, None)


@socketio.on("check_start")
def check_start(data):
    sn = ((data or {}).get("serial_number") or "").strip().lower()
    ts = start_screen_devices.get(sn)
    if ts and (time.time() - ts) < START_FLAG_TTL:
        emit(
            "start_status_update",
            {"serial_number": sn, "status": "start_screen"},
            to=request.sid,
        )
    elif ts:
        start_screen_devices.pop(sn, None)


@socketio.on("check_self_cleaning_in_progress")
def check_self_cleaning_in_progress(data):
    sn = ((data or {}).get("serial_number") or "").strip().lower()
    ts = self_cleaning_progress_devices.get(sn)
    if ts and (time.time() - ts) < SELF_CLEANING_TTL:
        emit(
            "self_cleaning_in_progress_update",
            {"serial_number": sn, "status": "self_cleaning_in_progress"},
            to=request.sid,
        )
    elif ts:
        self_cleaning_progress_devices.pop(sn, None)


@socketio.on("clear_self_cleaning_in_progress")
def clear_self_cleaning_in_progress(data):
    sn = ((data or {}).get("serial_number") or "").strip().lower()
    if sn:
        self_cleaning_progress_devices.pop(sn, None)


@socketio.on("check_cleaning_done")
def check_cleaning_done(data):
    sn = ((data or {}).get("serial_number") or "").strip().lower()
    ts = cleaning_done_nav_devices.get(sn)
    if ts and (time.time() - ts) < CLEANING_DONE_NAV_TTL:
        emit(
            "cleaning_done_update",
            {"serial_number": sn, "status": "cleaning_done"},
            to=request.sid,
        )
    elif ts:
        cleaning_done_nav_devices.pop(sn, None)


@socketio.on("clear_cleaning_done")
def clear_cleaning_done(data):
    sn = ((data or {}).get("serial_number") or "").strip().lower()
    if sn:
        cleaning_done_nav_devices.pop(sn, None)


@socketio.on("check_grain_confirmation")
def check_grain_confirmation(data):
    sn = ((data or {}).get("serial_number") or "").strip().lower()
    ts = grain_confirmation_devices.get(sn)
    if ts and (time.time() - ts) < GRAIN_CONFIRMATION_TTL:
        current_grain = get_current_grain(sn)
        emit(
            "grain_confirmation_update",
            {
                "serial_number": sn,
                "status": "grain_confirmation",
                "grain_code": current_grain["code"] if current_grain else None,
                "grain": current_grain["grain"] if current_grain else None,
                "texture": current_grain["texture"] if current_grain else None,
            },
            to=request.sid,
        )
    elif ts:
        grain_confirmation_devices.pop(sn, None)


@socketio.on("clear_grain_confirmation")
def clear_grain_confirmation(data):
    sn = ((data or {}).get("serial_number") or "").strip().lower()
    if sn:
        grain_confirmation_devices.pop(sn, None)


@socketio.on("check_milling_pending")
def check_milling_pending(data):
    sn = ((data or {}).get("serial_number") or "").strip().lower()
    info = milling_pending_devices.get(sn)
    if info and (time.time() - info["timestamp"]) < MILLING_PENDING_TTL:
        emit(
            "milling_pending_update",
            {
                "serial_number": sn,
                "action": info["action"],
                "stage": info["stage"],
            },
            to=request.sid,
        )
    elif info:
        milling_pending_devices.pop(sn, None)


@socketio.on("check_previous_grinding")
def check_previous_grinding(data):
    sn = ((data or {}).get("serial_number") or "").strip().lower()
    ts = previous_grinding_devices.get(sn)
    if ts and (time.time() - ts) < PREVIOUS_GRINDING_TTL:
        current_grain = get_current_grain(sn)
        emit(
            "previous_grinding_update",
            {
                "serial_number": sn,
                "status": "previous_grinding",
                "grain_code": current_grain["code"] if current_grain else None,
                "grain": current_grain["grain"] if current_grain else None,
                "texture": current_grain["texture"] if current_grain else None,
            },
            to=request.sid,
        )
    elif ts:
        previous_grinding_devices.pop(sn, None)


@socketio.on("clear_previous_grinding")
def clear_previous_grinding(data):
    sn = ((data or {}).get("serial_number") or "").strip().lower()
    if sn:
        previous_grinding_devices.pop(sn, None)


# "Grain Selection page" -> app SelectGrain screen
@socketio.on("check_grain_selection")
def check_grain_selection(data):
    sn = ((data or {}).get("serial_number") or "").strip().lower()
    ts = grain_selection_devices.get(sn)
    if ts and (time.time() - ts) < GRAIN_SELECTION_TTL:
        emit(
            "grain_selection_update",
            {"serial_number": sn, "status": "grain_selection"},
            to=request.sid,
        )
    elif ts:
        grain_selection_devices.pop(sn, None)


@socketio.on("clear_grain_selection")
def clear_grain_selection(data):
    sn = ((data or {}).get("serial_number") or "").strip().lower()
    if sn:
        grain_selection_devices.pop(sn, None)


# ============================================================
# START FLASK WITH SOCKETIO
# ============================================================

if __name__ == "__main__":
    init_app()

    socketio.run(
        app,
        host="0.0.0.0",
        port=5007,
        debug=True,
        use_reloader=False,
    )