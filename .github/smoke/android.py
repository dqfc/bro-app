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
try:
    find("Log in to Bro app", 40); shot("login")
    tap("Username"); adb("shell", "input", "text", "olive")
    tap("Password"); adb("shell", "input", "text", "correct%shorse"); adb("shell", "input", "keyevent", "66"); time.sleep(4)
    find("Settings", 20); shot("home")
    tap("Friends"); shot("friends"); tap("Accept"); tap("All Friends"); shot("all-friends"); back()
    tap("Bro app"); shot("server"); tap("general"); time.sleep(2); shot("chat")
    tap("Message #general"); adb("shell", "input", "text", "hello%sfrom%sAndroid"); time.sleep(1); shot("typing"); tap("Send"); time.sleep(1); shot("sent")
    find("hello from Android")
    back()
    tap("hello from Android", hold=True); shot("options"); back()
    for _ in range(6): adb("shell", "input", "swipe", "500", "700", "500", "1700", "150")
    time.sleep(2); shot("older"); tap("Latest messages"); shot("latest")
    back(); tap("Kitchen"); time.sleep(12); shot("voice"); tap("Mute"); shot("muted"); tap("Unmute"); tap("Turn camera on"); time.sleep(6); shot("camera"); tap("Leave call"); back()
    tap("Settings"); shot("settings"); tap("Look and sound"); tap("Test sound"); shot("look"); back(); back()
    tap("Add a server"); shot("add-server"); back()
finally:
    crash = adb("logcat", "-d", "-s", "AndroidRuntime:E", "BroApp:*"); print(crash[-6000:]); shot("end")
if "FATAL" in crash or "app.bro.client" not in adb("shell", "ps", "-A"): raise SystemExit("It crashed")
