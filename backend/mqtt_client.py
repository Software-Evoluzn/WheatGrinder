import json
import re
import time
import paho.mqtt.client as mqtt

from database import get_cursor, get_db
from extensions import socketio
import control_mode as cm

MQTT_BROKER = "evoluzn.org"
MQTT_PORT = 18889
MQTT_USERNAME = "evzin_led"
MQTT_PASSWORD = "63I9YhMaXpa49Eb"

global_client = None

device_statuses = {}
cleaning_done_devices = {}
cleaning_progress_devices = {}  # { "softelf0c097": {"progress": 70, "timestamp": ...} }
pause_screen_devices = {}
grain_over_devices = {}
cleaning_done_nav_devices = {}

ready_to_clean_devices = {}
start_screen_devices = {}

self_cleaning_progress_devices = {}
grain_confirmation_devices = {}  # navigate app to GrainConfirmation screen

# START / PAUSE operated from the DWIN display:
#   Start Button Click -> Start Button Select Screen -> Please Wait Screen -> Start Button Select Screen
#   Pause Button click -> Pause Button Select Screen -> Pause In Progress Screen -> Pause Button Select Screen
# { "softelf0c09a": {"action": "START" | "PAUSE", "stage": "click" | "wait", "timestamp": ...} }
milling_pending_devices = {}

# "Previouse Grinding Showing Screen": machine came back (power cut / offline)
# while grinding was active -> app shows ResumeGrindingScreen
previous_grinding_devices = {}

# "Grain Selection page": machine display grain selection par hai
# -> app SelectGrain screen kholta hai
grain_selection_devices = {}

# Latest grain + texture reported by the device in its periodic status message
# {device_id:softelF0C09A:1.0.0:7:0:0:2}
#                               |       `-- last number = grain code (2 = chana_dal)
#                               `---------- first number = texture level (7)
device_grain_codes = {}  # { "softelf0c09a": {"code": 2, "grain": "chana_dal", "texture": 7, "timestamp": ...} }

# grain code (from device)  ->  grain id (used by the app)
GRAIN_CODE_MAP = {
    1: "wheat",
    2: "chana_dal",
    3: "rice",
    4: "ragi",
    5: "jowar",
    6: "bajra",
    7: "others",   # haldi / other
    8: "masala",
    9: "fada",
}
FLOW_GROUP = None

# pause ke baad heartbeat ka texture/flow ignore karna hai
texture_locked_devices = set()

PAUSE_FLAG_TTL = 60
CLEANING_FLAG_TTL = 60
GRAIN_OVER_FLAG_TTL = 60
READY_TO_CLEAN_TTL = 60
START_FLAG_TTL = 60
SELF_CLEANING_TTL = 60
CLEANING_DONE_NAV_TTL = 60
GRAIN_CONFIRMATION_TTL = 60
GRAIN_CODE_TTL = 30  # device sends status every ~10s
MILLING_PENDING_TTL = 30
PREVIOUS_GRINDING_TTL = 60
GRAIN_SELECTION_TTL = 30

# ---- Offline -> Online tracking ----
# "Previous Grinding" screen sirf tab dikhegi jab device offline hokar wapas aaya ho
device_last_msg_at = {}   # { sn: last MQTT message time }
offline_devices = {}      # { sn: offline / LWT message ka time }
recovered_devices = {}    # { sn: wapas online aane ka time }

OFFLINE_GAP_SEC = 40      # heartbeat ~10s; itni der chup = device offline tha
RESUME_WINDOW_SEC = 120   # online aane ke baad itni der tak Previous Grinding valid


def get_current_grain(sn_lower):
    """Latest grain reported by the device, or None if unknown / stale."""
    info = device_grain_codes.get(sn_lower)
    if info and (time.time() - info["timestamp"]) < GRAIN_CODE_TTL:
        return info
    return None


def _db_says_offline(device_id):
    """Server restart ke baad memory khaali hoti hai -> DB se check karo."""
    try:
        cur = get_cursor()
        cur.execute(
            """
            SELECT is_online,
                   TIMESTAMPDIFF(SECOND, last_seen, NOW()) AS gap
            FROM product_registrations
            WHERE LOWER(serial_number) = %s
            """,
            (device_id.lower(),),
        )
        row = cur.fetchone()
        if not row:
            return False
        gap = row.get("gap")
        return row.get("is_online") == 0 or (gap is not None and gap > OFFLINE_GAP_SEC)
    except Exception as e:
        print(f"[DB] offline check failed: {e}")
        return False


def track_connectivity(sn_lower, device_id, is_offline_msg):
    """Har message par call hota hai. Offline -> online transition pakadta hai."""
    now = time.time()

    if is_offline_msg:
        cm.reset(sn_lower, device_id)  # machine band -> mode reset
        offline_devices[sn_lower] = now
        recovered_devices.pop(sn_lower, None)
        device_last_msg_at[sn_lower] = now
        return

    last = device_last_msg_at.get(sn_lower)
    if sn_lower in offline_devices:
        was_offline = True                            # offline / LWT message aaya tha
    elif last is None:
        was_offline = _db_says_offline(device_id)     # server restart ke baad
    else:
        was_offline = (now - last) > OFFLINE_GAP_SEC  # power cut, LWT nahi aaya

    if was_offline:
        # server restart (last is None) par saved mode ko mat hatao
        if last is not None:
            cm.reset(sn_lower, device_id)
        offline_devices.pop(sn_lower, None)
        recovered_devices[sn_lower] = now
        print(f"🔌 {device_id} offline se wapas online aaya")

    device_last_msg_at[sn_lower] = now


def recently_recovered(sn_lower):
    ts = recovered_devices.get(sn_lower)
    return ts is not None and (time.time() - ts) < RESUME_WINDOW_SEC


def update_device_status(serial_number, status):
    """Asynchronously or silently update DB without blocking real-time flow."""
    try:
        cur = get_cursor()
        cur.execute(
            """
            UPDATE product_registrations
            SET is_online = %s, last_seen = NOW()
            WHERE serial_number = %s
        """,
            (1 if status == "online" else 0, serial_number),
        )
        get_db().commit()
    except Exception as e:
        print(f"[DB] status update failed: {e}")


def on_connect(client, userdata, flags, rc, properties=None):
    if rc == 0:
        print("MQTT connected successfully")
        client.subscribe("#")
    else:
        print(f"MQTT connection failed. Error code: {rc}")


def on_message(client, userdata, msg):
    try:
        payload = msg.payload.decode("utf-8").strip()
        print(f"MQTT Received | Topic: {msg.topic} | Payload: {payload}")

        clean_payload = payload.strip("{}")
        device_id = None
        message_text = clean_payload

        # Case 1: {device_id:softelF0C052:Cleaning Process 70% Completed}
        if "device_id:" in clean_payload:
            parts = clean_payload.split(":")
            if len(parts) >= 2:
                device_id = parts[1].strip()
                message_text = (
                    ":".join(parts[2:]).strip()
                    if len(parts) > 2
                    else clean_payload
                )

        # Case 2: {softelF0C052:online} or {softelF0C052:Self Cleaning is Done}
        elif ":" in clean_payload:
            parts = clean_payload.split(":", 1)
            device_id = parts[0].strip()
            message_text = parts[1].strip()

        # Fallback: topic ka first segment (e.g. "softelF0C052/status")
        if not device_id and msg.topic:
            device_id = msg.topic.split("/")[0].strip()

        if not device_id:
            print(f"[MQTT] No device_id for topic {msg.topic}")
            return

        sn_lower = device_id.lower()
        payload_lower = payload.lower()

        is_cleaning_done = (
            "self cleaning is done" in payload_lower
            or "discard contents" in payload_lower
        )

        # Match any cleaning percentage message e.g. "Cleaning Process 70% Completed"
        cleaning_percent = None
        if "cleaning" in payload_lower and "%" in payload_lower:
            match = re.search(r"(\d+)\s*%", payload_lower)
            if match:
                cleaning_percent = int(match.group(1))

        is_pause_screen = "pause button select screen" in payload_lower
        is_start_screen = (
            "start button select screen" in payload_lower
            or "startgrinding msg recived" in payload_lower
            or "startgrinding msg received" in payload_lower
        )
        is_grain_over = (
            "grain over" in payload_lower
            or "load more grain" in payload_lower
        )

        is_ready_to_clean = "press ready to initiate cleaning process" in payload_lower
        is_self_cleaning_in_progress = "self cleaning in progress" in payload_lower
        is_grain_confirmation = (
            "start or change grinding setting" in payload_lower
            or "start or change texture screen" in payload_lower
        )

        # Machine back online with an unfinished grinding process
        is_previous_grinding = (
            "previouse grinding showing screen" in payload_lower
            or "previous grinding showing screen" in payload_lower
        )

        # {device_id:softelF0C09A:Grain Selection page} -> SelectGrain screen
        is_grain_selection = "grain selection page" in payload_lower

        # START / PAUSE pressed on the DWIN display (see milling_pending_devices)
        is_start_click = "start button click" in payload_lower
        is_pause_click = "pause button click" in payload_lower
        is_pause_wait = "pause in progress screen" in payload_lower
        # "Please Wait Screen" counts as START wait only right after a start click
        prev_pending = milling_pending_devices.get(sn_lower)
        is_start_wait = (
            "please wait screen" in payload_lower
            and prev_pending is not None
            and prev_pending["action"] == "START"
            and (time.time() - prev_pending["timestamp"]) < MILLING_PENDING_TTL
        )
        if is_pause_click or is_pause_wait or is_pause_screen:
            texture_locked_devices.add(sn_lower)
        elif (
            is_start_click
            or is_start_screen
            or is_grain_selection
            or "texture button click" in payload_lower
        ):
            texture_locked_devices.discard(sn_lower)

        # Periodic status e.g. "1.0.0:7:0:0:2"
        #   1st number after version = texture level, last number = grain code
        grain_code = None
        grain_texture = None
        grain_flow = None
        hb = re.match(
            r"^\s*\d+(?:\.\d+)*:(\d+):(\d+):(\d+):(\d+)\s*$", message_text
        )
        if hb:
            code = int(hb.group(4))
            if code in GRAIN_CODE_MAP:
                grain_code = code
                grain_texture = int(hb.group(1))
                # flow sirf "others" grain ke liye
                if FLOW_GROUP and GRAIN_CODE_MAP[code] == "others":
                    grain_flow = int(hb.group(FLOW_GROUP))

                # lock hai to pause se pehle wali value hi bhejo
        if grain_code is not None and sn_lower in texture_locked_devices:
            prev = device_grain_codes.get(sn_lower)
            same_grain = prev is not None and prev["code"] == grain_code
            grain_texture = prev["texture"] if same_grain else None
            grain_flow = prev.get("flow") if same_grain else None

        if is_pause_screen:
            status = "pause_screen"
        elif is_start_screen:
            status = "start_screen"
        elif is_cleaning_done:
            status = "cleaning_done"
        elif cleaning_percent is not None:
            status = "cleaning_progress"
        elif is_grain_over:
            status = "grain_over"
        elif is_ready_to_clean:
            status = "ready_to_clean"
        elif is_self_cleaning_in_progress:
            status = "self_cleaning_in_progress"
        elif is_grain_confirmation:
            status = "grain_confirmation"
        elif is_grain_selection:
            status = "grain_selection"
        else:
            status = message_text.lower()

        if status in ["offline", "disconnected"]:
            connectivity_state = "offline"
        else:
            connectivity_state = "online"

        # Offline -> online transition track karo (DB update se PEHLE,
        # kyunki update_device_status is_online / last_seen overwrite karta hai)
        track_connectivity(sn_lower, device_id, connectivity_state == "offline")

        # ---- Control mode (DWIN / App / Both) ----
        # Naya cycle: mode dobara poochha ja sakta hai
        if is_ready_to_clean:
            cm.reset(sn_lower, device_id)
        # App ne selfCleaningProcess bheja tha, uska machine se jawab
        if "selfcleaningprocess msg rec" in payload_lower:
            cm.mark_app_command(sn_lower)

        # "In Progress" bina app command ke aaya -> user ne DWIN par READY dabaya
        ask_control = is_self_cleaning_in_progress and cm.needs_choice(sn_lower)
        if ask_control:
            cm.request_choice(sn_lower, device_id)

        dwin_only = cm.is_dwin(sn_lower)
        if dwin_only:
            status = connectivity_state  # raw screen name app tak na jaye

        device_statuses[sn_lower] = {
            "status": connectivity_state,
            "raw_status": status,
            "timestamp": time.time(),
        }

        update_device_status(device_id, connectivity_state)

        socketio.emit(
            "device_status_update",
            {
                "serial_number": device_id,
                "status": connectivity_state,
                "raw_status": status,
                "message": "" if dwin_only else payload,
            },
        )

        # Grain code cache hamesha rakho (baad mein app control le to kaam aaye)
        if grain_code is not None:
            device_grain_codes[sn_lower] = {
                "code": grain_code,
                "grain": GRAIN_CODE_MAP[grain_code],
                "texture": grain_texture,
                "flow": grain_flow,
                "timestamp": time.time(),
            }

        # DWIN mode ya user ka jawab baaki hai -> app ko koi screen event nahi
        if dwin_only or ask_control:
            return

        if is_pause_screen:
            print(f"⏸️ Emitting pause_status_update for {device_id}")
            pause_screen_devices[sn_lower] = time.time()
            socketio.emit(
                "pause_status_update",
                {
                    "serial_number": device_id,
                    "status": "pause_screen",
                    "message": payload,
                },
            )

        if is_start_screen:
            print(f"▶️ Emitting start_status_update for {device_id}")
            start_screen_devices[sn_lower] = time.time()
            socketio.emit(
                "start_status_update",
                {
                    "serial_number": device_id,
                    "status": "start_screen",
                    "message": payload,
                },
            )

        # Real-time cleaning percentage emit (10%, 20%, 30%... 100%)
        if cleaning_percent is not None:
            print(f"🧹 Emitting cleaning progress {cleaning_percent}% for {device_id}")
            cleaning_done_devices.pop(sn_lower, None)
            cleaning_progress_devices[sn_lower] = {
                "progress": cleaning_percent,
                "timestamp": time.time(),
            }
            socketio.emit(
                "cleaning_status_update",
                {
                    "serial_number": device_id,
                    "status": "cleaning_progress",
                    "progress": cleaning_percent,
                    "message": payload,
                },
            )

        if is_cleaning_done:
            print(f"✅ Emitting cleaning_status_update for {device_id}")
            cleaning_done_devices[sn_lower] = time.time()
            cleaning_progress_devices.pop(sn_lower, None)
            socketio.emit(
                "cleaning_status_update",
                {
                    "serial_number": device_id,
                    "status": "cleaning_done",
                    "progress": 100,
                    "message": payload,
                },
            )

            print(f"🟢 Emitting cleaning_done_update for {device_id}")
            cleaning_done_nav_devices[sn_lower] = time.time()
            socketio.emit(
                "cleaning_done_update",
                {
                    "serial_number": device_id,
                    "status": "cleaning_done",
                    "message": message_text,
                },
            )

        if is_grain_over:
            print(f"⚠️ Emitting grain_over_alert for {device_id}")
            grain_over_devices[sn_lower] = time.time()
            socketio.emit(
                "grain_over_alert",
                {
                    "serial_number": device_id,
                    "status": "grain_over",
                    "title": "Grain Over!",
                    "message": message_text,
                },
            )

        if is_ready_to_clean:
            print(f"🧼 Emitting ready_to_clean_update for {device_id}")
            ready_to_clean_devices[sn_lower] = time.time()
            socketio.emit(
                "ready_to_clean_update",
                {
                    "serial_number": device_id,
                    "status": "ready_to_clean",
                    "message": message_text,
                },
            )

        if is_self_cleaning_in_progress:
            print(f"🧽 Emitting self_cleaning_in_progress_update for {device_id}")
            self_cleaning_progress_devices[sn_lower] = time.time()
            socketio.emit(
                "self_cleaning_in_progress_update",
                {
                    "serial_number": device_id,
                    "status": "self_cleaning_in_progress",
                    "message": message_text,
                },
            )

        # Live grain sync (every ~10s) -> app updates GrainConfirmation screen
        if grain_code is not None:
            grain_id = GRAIN_CODE_MAP[grain_code]
            socketio.emit(
                "grain_code_update",
                {
                    "serial_number": device_id,
                    "grain_code": grain_code,
                    "grain": grain_id,
                    "flow": grain_flow,
                    "texture": grain_texture,
                },
            )

        if is_grain_confirmation:
            print(f"🌾 Emitting grain_confirmation_update for {device_id}")
            grain_confirmation_devices[sn_lower] = time.time()
            current_grain = get_current_grain(sn_lower)
            socketio.emit(
                "grain_confirmation_update",
                {
                    "serial_number": device_id,
                    "status": "grain_confirmation",
                    "message": message_text,
                    "grain_code": current_grain["code"] if current_grain else None,
                    "grain": current_grain["grain"] if current_grain else None,
                    "texture": current_grain["texture"] if current_grain else None,
                },
            )

        # Previous Grinding screen SIRF tab jab device offline hokar wapas aaya ho
        if is_previous_grinding:
            if not recently_recovered(sn_lower):
                print(
                    f"⏭️ Previous grinding ignored for {device_id} "
                    f"(device offline nahi gaya tha)"
                )
            else:
                # Ek recovery = ek hi baar screen
                recovered_devices.pop(sn_lower, None)

                print(f"♻️ Emitting previous_grinding_update for {device_id}")
                previous_grinding_devices[sn_lower] = time.time()
                current_grain = get_current_grain(sn_lower)
                socketio.emit(
                    "previous_grinding_update",
                    {
                        "serial_number": device_id,
                        "status": "previous_grinding",
                        "message": message_text,
                        "grain_code": current_grain["code"] if current_grain else None,
                        "grain": current_grain["grain"] if current_grain else None,
                        "texture": current_grain["texture"] if current_grain else None,
                    },
                )

        # Machine display Grain Selection page par -> app SelectGrain screen
        if is_grain_selection:
            print(f"🌾 Emitting grain_selection_update for {device_id}")
            grain_selection_devices[sn_lower] = time.time()
            socketio.emit(
                "grain_selection_update",
                {
                    "serial_number": device_id,
                    "status": "grain_selection",
                    "message": message_text,
                },
            )

        # DWIN display: START / PAUSE clicked -> app shows "Please Wait" until done
        if is_start_click or is_start_wait or is_pause_click or is_pause_wait:
            action = "START" if (is_start_click or is_start_wait) else "PAUSE"
            stage = "click" if (is_start_click or is_pause_click) else "wait"
            print(f"🕹️ Emitting milling_pending_update {action}/{stage} for {device_id}")
            milling_pending_devices[sn_lower] = {
                "action": action,
                "stage": stage,
                "timestamp": time.time(),
            }
            socketio.emit(
                "milling_pending_update",
                {
                    "serial_number": device_id,
                    "action": action,
                    "stage": stage,
                    "message": message_text,
                },
            )

        # Final select screen after the wait screen -> flow finished
        pending = milling_pending_devices.get(sn_lower)
        if (
            pending
            and pending["stage"] == "wait"
            and (
                (is_start_screen and pending["action"] == "START")
                or (is_pause_screen and pending["action"] == "PAUSE")
            )
        ):
            milling_pending_devices.pop(sn_lower, None)

    except Exception as e:
        print(f"MQTT message processing error: {e}")


def start_mqtt():
    global global_client

    try:
        client = mqtt.Client(mqtt.CallbackAPIVersion.VERSION2)
    except AttributeError:
        client = mqtt.Client()

    client.username_pw_set(MQTT_USERNAME, MQTT_PASSWORD)
    client.on_connect = on_connect
    client.on_message = on_message

    try:
        client.connect(MQTT_BROKER, MQTT_PORT, keepalive=60)
        client.loop_start()
        global_client = client
        return client
    except Exception as e:
        print(f"MQTT connection error: {e}")
        return None


def publish_message(topic, message):
    """message can be a plain string (device commands) or a dict (sent as JSON)."""
    global global_client

    if global_client is None:
        print("[MQTT] Client is None. Attempting reconnect...")
        start_mqtt()

    if not (global_client and global_client.is_connected()):
        print("[MQTT] Client not connected")
        return False

    try:
        payload = message if isinstance(message, str) else json.dumps(message)
        info = global_client.publish(topic, payload, qos=1)
        info.wait_for_publish(timeout=5)
        print(f"MQTT Published | Topic: {topic} | Payload: {payload}")
        return info.is_published()
    except Exception as e:
        print(f"Failed to publish MQTT message: {e}")
        return False


def subscribe_to_device(serial_number):
    if global_client and global_client.is_connected():
        global_client.subscribe(f"{serial_number}/#")
        print(f"Subscribed dynamically to: {serial_number}/#")