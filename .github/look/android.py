# Tries the newest parts of the Android app in an emulator, emoji included.
import re, subprocess, sys, time
import xml.etree.ElementTree as ET
out = sys.argv[1]
def adb(*a): return subprocess.run(["adb", *a], capture_output=True, text=True, timeout=60).stdout
n = 0
def shot(name):
    global n; n += 1
    open(f"{out}/{n:02}-{name}.png", "wb").write(subprocess.run(["adb", "exec-out", "screencap", "-p"], capture_output=True, timeout=60).stdout)
def nodes():
    adb("shell", "uiautomator", "dump", "/sdcard/u.xml")
    try: return list(ET.fromstring(adb("exec-out", "cat", "/sdcard/u.xml")).iter("node"))
    except ET.ParseError: return []
def find(label, tries=12, last=False):
    for _ in range(tries):
        hit = [x for x in nodes() if label in (x.get("text"), x.get("content-desc"))]
        if hit: return [int(v) for v in re.findall(r"\d+", hit[-1 if last else 0].get("bounds"))]
        time.sleep(1)
    shot("missing"); raise SystemExit(f"never saw {label!r}: " + repr([x.get("text") or x.get("content-desc") for x in nodes() if x.get("text") or x.get("content-desc")]))
def tap(label, hold=False, **k):
    a, b, c, d = find(label, **k); x, y = str((a + c) // 2), str((b + d) // 2)
    adb("shell", "input", *(["swipe", x, y, x, y, "900"] if hold else ["tap", x, y])); time.sleep(1.5); print("ok", label, flush=True)
def back(): adb("shell", "input", "keyevent", "4"); time.sleep(1.2)
import json, os, urllib.request
token = open(os.environ["RUNNER_TEMP"] + "/token").read().strip()
def api(m, p, b=None):
    r = urllib.request.Request("http://localhost:8787/api/" + p, method=m, data=json.dumps(b).encode() if b is not None else None, headers={"authorization": "Bearer " + token, "content-type": "application/json", "user-agent": "look"})
    return json.loads(urllib.request.urlopen(r).read())
def has(label, tries=4): 
    for _ in range(tries):
        if any(label in (x.get("text") or "") or label in (x.get("content-desc") or "") for x in nodes()): return True
        time.sleep(1)
    return False
general = next(c for c in api("GET", "servers")[0]["channels"] if c["type"] == "text")
api("POST", f"channels/{general['id']}/messages", {"content": "Hi 😂 :flag_cw: 👋🏽 1️⃣ 12 ❤️ **bold 🏴‍☠️** © 👨‍👩‍👧 🇬🇧 🫪 end"})
api("POST", f"channels/{general['id']}/messages", {"content": "👋🏽🏳️‍🌈😂"})
try:
    find("Log in to Bro app", 40)
    tap("Username"); adb("shell", "input", "text", "olive")
    tap("Password"); adb("shell", "input", "text", "correct%shorse"); adb("shell", "input", "keyevent", "66"); time.sleep(4)
    find("Settings", 20); shot("home"); tap("Bro app"); tap("general"); time.sleep(2); shot("chat-emoji")
    tap("Add files"); shot("plus"); tap("Emoji"); time.sleep(3); shot("picker"); tap("Skin tone 4"); shot("tone")
    adb("shell", "input", "swipe", "500", "2000", "500", "900", "120"); time.sleep(1); shot("picker-lower")
    tap("Search emoji"); adb("shell", "input", "text", "flag_c"); time.sleep(2); shot("search"); back(); back()
    if has("Search emoji", 1): back()
    tap("Message #general"); adb("shell", "input", "text", ":flag_cw:"); time.sleep(1); shot("typing"); tap("Send"); time.sleep(1); shot("sent"); back(); back()
    if not has("Direct messages", 2): back()
    tap("Direct messages"); shot("dms"); tap("Campers of the far northern lakes, 2026"); shot("group"); tap("More"); tap("Edit group"); shot("edit-group")
    adb("shell", "input", "swipe", "500", "1900", "500", "1200", "300"); time.sleep(1); shot("edit-group-lower")
    tap("Remove", last=True); shot("remove"); tap("Remove", last=True); time.sleep(2); back(); shot("removed"); print("RESULT removed message:", has("removed"))
    back(); tap("Settings"); tap("Switch account"); shot("accounts"); tap("Add an account"); shot("add")
    name = f"alt{int(time.time()) % 100000}"
    tap("Username"); adb("shell", "input", "text", name); tap("Display name"); adb("shell", "input", "text", "Second")
    tap("Password"); adb("shell", "input", "text", "password123"); back(); tap("Create account"); time.sleep(4); shot("second")
    tap("Settings"); tap("Switch account"); shot("two"); tap("@olive"); time.sleep(4); shot("back"); print("RESULT back as Olive:", has("Olive"))
finally:
    crash = adb("logcat", "-d", "-s", "AndroidRuntime:E", "BroApp:*"); print(crash[-6000:]); shot("end")
if "FATAL" in crash or "app.bro.client" not in adb("shell", "ps", "-A"): raise SystemExit("It crashed")
