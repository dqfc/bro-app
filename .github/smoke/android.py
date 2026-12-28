import re, subprocess, sys, time
import xml.etree.ElementTree as ET
out = sys.argv[1]
def adb(*a): return subprocess.run(["adb", *a], capture_output=True, text=True, timeout=60).stdout
n = 0
def shot(name):
    global n; n += 1
    open(f"{out}/{n:02}-{name}.png", "wb").write(subprocess.run(["adb", "exec-out", "screencap", "-p"], capture_output=True, timeout=60).stdout)
def nodes():
    adb("shell", "rm", "-f", "/sdcard/u.xml"); adb("shell", "uiautomator", "dump", "/sdcard/u.xml")
    try: return list(ET.fromstring(adb("exec-out", "cat", "/sdcard/u.xml")).iter("node"))
    except ET.ParseError: return []
W, H = [int(v) for v in re.findall(r"(\d+)x(\d+)", adb("shell", "wm", "size"))[-1]]
def find(label, tries=10, wake=None):
    for i in range(tries):
        hit = [x for x in nodes() if label in (x.get("text"), x.get("content-desc"))]
        if hit: return [int(v) for v in re.findall(r"\d+", hit[0].get("bounds"))]
        if wake and i % 2 == 0: adb("shell", "input", "tap", str(wake[0]), str(wake[1]))
        time.sleep(0.6)
    print("RESULT MISSING", label, [x.get("text") or x.get("content-desc") for x in nodes() if x.get("text") or x.get("content-desc")], flush=True); shot("missing")
def tap(label, **k):
    at = find(label, **k)
    if not at: return
    a, b, c, d = at; adb("shell", "input", "tap", str((a + c) // 2), str((b + d) // 2)); time.sleep(1.2); print("ok", label, at, flush=True); return at
def drag(x, y, x2, y2, ms=700): adb("shell", "input", "swipe", *map(str, (x, y, x2, y2, ms))); time.sleep(0.8)
def back(): adb("shell", "input", "keyevent", "4"); time.sleep(1.2)
def touch(f): open("/tmp/" + f, "w").close()
def state(): return [l.strip() for l in adb("shell", "dumpsys", "activity", "activities").splitlines() if "pinned" in l or "topResumedActivity" in l][:4]
try:
    adb("shell", "settings", "put", "secure", "immersive_mode_confirmations", "confirmed")
    find("Log in to Bro app", 40)
    tap("Username"); adb("shell", "input", "text", "olive")
    tap("Password"); adb("shell", "input", "text", "correct%shorse"); adb("shell", "input", "keyevent", "66"); time.sleep(4)
    find("Settings", 20); touch("ring")
    tap("Answer", tries=30); time.sleep(9); shot("panel")
    h = find("Size of the call"); x, y = (h[0] + h[2]) // 2, (h[1] + h[3]) // 2
    drag(x, y, x, y + H // 4); shot("panel-bigger")
    h = find("Size of the call"); print("RESULT handle moved", y, "->", (h[1] + h[3]) // 2, flush=True); y = (h[1] + h[3]) // 2
    drag(x, y, x, y - H); shot("panel-smallest"); adb("shell", "input", "tap", str(x), str((find("Size of the call")[1] + find("Size of the call")[3]) // 2)); drag(x, (find("Size of the call")[1] + find("Size of the call")[3]) // 2, x, H // 2)
    tap("Full screen"); shot("full")
    mid = (W // 2, H // 2)
    tap("Kim: screen"); shot("full-screen-share")
    time.sleep(6); shot("full-hidden"); adb("shell", "input", "tap", *map(str, mid)); time.sleep(0.6)
    tap("Turn sideways", wake=mid); time.sleep(2); shot("sideways"); time.sleep(5); shot("sideways-hidden")
    tap("Turn back", wake=(H // 2, W // 2)); time.sleep(2); shot("upright")
    tap("Show everyone", wake=mid); shot("full-everyone")
    tap("Kim: screen"); tap("Pop out", wake=mid); time.sleep(1); shot("popped")
    at = find("Full screen", wake=(int(W * .69), int(H * .4))); print("RESULT popped", at, flush=True)
    cx, cy = at[0] - 150, (at[1] + at[3]) // 2 + 90
    drag(cx, cy, cx - 250, cy + 300); shot("moved")
    adb("shell", "input", "tap", str(cx - 250), str(cy + 300)); time.sleep(0.5)
    g = find("Drag to change the size", wake=(cx - 250, cy + 300))
    if g: gx, gy = (g[0] + g[2]) // 2, (g[1] + g[3]) // 2; drag(gx, gy, gx + 200, gy + 120); shot("popped-bigger"); print("RESULT grip", g, "->", find("Drag to change the size", 3), flush=True)
    back(); shot("popped-elsewhere")
    adb("shell", "input", "keyevent", "3"); time.sleep(4); shot("pip"); print("RESULT home:", state(), flush=True); time.sleep(3); shot("pip-later")
    touch("stopscreen"); time.sleep(4); shot("pip-camera"); touch("stopcamera"); time.sleep(4); shot("pip-face")
    adb("shell", "am", "start", "-n", "app.bro.client/.MainActivity"); time.sleep(3); shot("returned"); print("RESULT back:", state(), flush=True)
    p = [l for l in adb("shell", "dumpsys", "window", "displays").splitlines() if "mCurrentFocus" in l]; print("RESULT", p, flush=True)
    tap("In call"); time.sleep(1); shot("call-chat"); tap("Put it back here"); time.sleep(1); shot("put-back")
    adb("shell", "input", "keyevent", "3"); time.sleep(3); shot("home-without-video"); print("RESULT home without video:", state(), flush=True)
    adb("shell", "am", "start", "-n", "app.bro.client/.MainActivity"); time.sleep(2); tap("Leave call"); shot("left")
finally:
    crash = adb("logcat", "-d", "-s", "AndroidRuntime:E", "BroApp:*"); print(crash[-6000:]); shot("end")
if "FATAL" in crash: raise SystemExit("RESULT It crashed")
