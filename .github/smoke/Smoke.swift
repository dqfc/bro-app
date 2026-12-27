import XCTest

final class Smoke: XCTestCase {
    let app = XCUIApplication()
    func shot(_ name: String) {
        let a = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        a.name = name; a.lifetime = .keepAlways; add(a)
    }
    func find(_ text: String) -> XCUIElement { app.descendants(matching: .any).matching(NSPredicate(format: "label == %@", text)).firstMatch }
    func at(_ x: CGFloat, _ y: CGFloat) -> XCUICoordinate { app.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: x, dy: y)) }

    func open() -> XCUIElement {
        app.launchEnvironment = ["BRO_SERVER": "http://localhost:8787", "BRO_TOKEN": ProcessInfo.processInfo.environment["BRO_TOKEN"] ?? ""]
        app.launchArguments = ["-bro.keepRunning", "<74727565>", "-bro.klipy-media", "<7b22676966732f746573742d676966223a207b22737263223a202268747470733a2f2f7374617469632e6b6c6970792e636f6d2f69692f39333564376162396438633632303235383061363638343231393430656338312f31342f61662f4a555973477372632e77656270222c20227072657669657755726c223a202268747470733a2f2f7374617469632e6b6c6970792e636f6d2f69692f39333564376162396438633632303235383061363638343231393430656338312f31342f61662f53453732343730772e77656270222c20227769647468223a203439382c2022686569676874223a203439382c2022766964656f223a202268747470733a2f2f7374617469632e6b6c6970792e636f6d2f69692f39333564376162396438633632303235383061363638343231393430656338312f31342f61662f56366461384177692e6d7034222c202270726576696577566964656f223a202268747470733a2f2f7374617469632e6b6c6970792e636f6d2f69692f39333564376162396438633632303235383061363638343231393430656338312f31342f61662f33633254716431532e6d7034227d7d>"]
        app.launch()
        let alert = XCUIApplication(bundleIdentifier: "com.apple.springboard").buttons["Allow"]
        if alert.waitForExistence(timeout: 5) { alert.tap(); sleep(1) }
        if !find("general").waitForExistence(timeout: 4) || !find("general").isHittable { find("Bro app").tap(); sleep(1) }
        shot("list"); find("general").tap()
        let plain = find("Plain two")
        if !plain.waitForExistence(timeout: 10) { print("RESULT no messages"); shot("lost") }
        return plain
    }

    // MARK: Opening a chat from its notification

    func post(_ path: String, _ token: String, _ body: [String: Any]) -> [String: Any] {
        var req = URLRequest(url: URL(string: "http://localhost:8787/api/" + path)!)
        req.httpMethod = "POST"; req.httpBody = try! JSONSerialization.data(withJSONObject: body)
        req.setValue("application/json", forHTTPHeaderField: "content-type"); req.setValue("Bearer " + token, forHTTPHeaderField: "authorization")
        var out: [String: Any] = [:]; let done = DispatchSemaphore(value: 0)
        URLSession.shared.dataTask(with: req) { d, _, e in
            if let e { print("RESULT request failed \(e)") }
            out = d.flatMap { try? JSONSerialization.jsonObject(with: $0) as? [String: Any] } ?? [:]; done.signal()
        }.resume()
        done.wait(); return out
    }
    lazy var who = try! JSONSerialization.jsonObject(with: Data(contentsOf: URL(fileURLWithPath: "/tmp/say.json"))) as! [String: String]
    func dm(_ from: String, _ text: String) {
        let ch = post("dms", who[from]!, ["userIds": [who["olive"]!]])["id"] as! String
        _ = post("channels/\(ch)/messages", who[from]!, ["content": text])
    }
    func has(_ text: String) -> XCUIElement { app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", text)).firstMatch }
    func title(_ name: String) -> XCUIElement { app.navigationBars.buttons.matching(NSPredicate(format: "label CONTAINS %@", name)).firstMatch }
    func check(_ what: String, _ name: String) {
        let ok = title(name).waitForExistence(timeout: 3) && !app.navigationBars["Edit group"].exists
        print("RESULT \(what): \(ok ? "opens" : "NOTHING")"); XCTAssert(ok, what); shot(what)
    }
    func banner(_ text: String) -> XCUIElement {
        let b = app.buttons.matching(NSPredicate(format: "label CONTAINS %@", text)).firstMatch
        print("RESULT banner \(text): \(b.waitForExistence(timeout: 4)) \(b.frame) hittable \(b.exists && b.isHittable)"); return b
    }
    func tapAt(_ b: XCUIElement) { at(b.frame.midX, b.frame.midY).tap() }
    func toDms() { app.navigationBars.buttons["Back"].firstMatch.tap(); sleep(1) }
    func row(_ name: String) -> XCUIElement { app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", name)).firstMatch }

    func edit() { row("Campers").tap(); sleep(1); title("Campers").tap(); sleep(1) }
    func type(_ f: XCUIElement, _ what: String, _ text: String) {
        for go in 1...4 {
            f.tap(); sleep(5)
            if app.keyboards.firstMatch.exists { print("RESULT \(what): keyboard stayed, go \(go)"); f.typeText(text); return }
            print("RESULT \(what): KEYBOARD CLOSED, go \(go)")
        }
    }
    let board = XCUIApplication(bundleIdentifier: "com.apple.springboard")
    func touch(_ name: String) { try! Data().write(to: URL(fileURLWithPath: "/tmp/" + name)) }
    func buttons(_ a: XCUIApplication) -> String { a.buttons.allElementsBoundByIndex.prefix(40).map(\.label).filter { !$0.isEmpty }.joined(separator: ", ") }
    func pick() -> String {
        for (where_, a) in [("system", board), ("app", app)] {
            for label in ["Accept", "Answer"] where a.buttons[label].firstMatch.exists { a.buttons[label].firstMatch.tap(); return where_ }
        }
        return "NOTHING"
    }
    func tapIf(_ label: String) { let b = app.buttons[label].firstMatch; if b.exists { b.tap() } else { print("RESULT no button: \(label)") } }
    func inCall(_ what: String) {
        let ok = app.buttons["Leave call"].firstMatch.waitForExistence(timeout: 25)
        print("RESULT \(what): \(ok ? "in the call" : "NOT IN THE CALL")"); XCTAssert(ok, what); sleep(6); shot(what)
    }
    func skipPaste() {
        continueAfterFailure = true
        _ = open()
        let box = app.textViews.firstMatch; print("RESULT box: \(box.waitForExistence(timeout: 5)) \(box.frame) \(box.label)")
        box.tap(); sleep(2); box.typeText("Look at this"); sleep(1); shot("typed")
        UIPasteboard.general.image = UIGraphicsImageRenderer(size: CGSize(width: 300, height: 200)).image { c in UIColor.systemTeal.setFill(); c.fill(CGRect(x: 0, y: 0, width: 300, height: 200)) }
        box.press(forDuration: 1.2); sleep(2)
        let paste = app.menuItems["Paste"].firstMatch.exists ? app.menuItems["Paste"].firstMatch : app.buttons["Paste"].firstMatch
        print("RESULT paste offered for a picture: \(paste.exists)"); XCTAssert(paste.exists); shot("menu")
        if paste.exists { paste.tap() }; sleep(3)
        if board.buttons["Allow Paste"].exists { print("RESULT asked"); board.buttons["Allow Paste"].tap(); sleep(3) }
        shot("pasted"); let there = has("Remove ").exists; print("RESULT picture attached: \(there)"); XCTAssert(there)
        app.buttons["Send"].firstMatch.tap(); sleep(4); shot("sent"); print("RESULT sent: \(!has("Remove ").exists) box now '\(box.value ?? "")'")
        UIPasteboard.general.string = "copied words"
        box.tap(); sleep(1); box.tap(); sleep(2); shot("text menu")
        let words = app.menuItems["Paste"].firstMatch; print("RESULT paste offered for text: \(words.exists)"); if words.exists { words.tap(); sleep(2) }
        if board.buttons["Allow Paste"].exists { board.buttons["Allow Paste"].tap(); sleep(1) }
        box.typeText("\nline two\nline three"); sleep(1); print("RESULT text: \(box.value ?? "") height \(box.frame.height)"); shot("lines")
    }
    func testCalls() {
        continueAfterFailure = true
        for f in ["ring", "hang"] { try? FileManager.default.removeItem(atPath: "/tmp/" + f) }
        addUIInterruptionMonitor(withDescription: "ask") { a in for b in ["Allow", "OK"] where a.buttons[b].exists { a.buttons[b].tap(); return true }; return false }
        _ = open(); toDms(); shot("dms")
        // Ringing with the app open.
        touch("ring"); sleep(16); shot("ringing")
        print("RESULT system buttons: \(buttons(board))"); print("RESULT app buttons: \(buttons(app))")
        print("RESULT answered in: \(pick())"); inCall("answered")
        tapIf("Mute"); sleep(2); print("RESULT muted: \(app.buttons["Unmute"].firstMatch.exists)")
        tapIf("Unmute"); sleep(2); print("RESULT unmuted: \(app.buttons["Mute"].firstMatch.exists)")
        tapIf("Leave call"); sleep(4); shot("left"); print("RESULT left: \(!app.buttons["Leave call"].firstMatch.exists)")
        touch("hang"); sleep(3)
        // They give up before you answer.
        touch("ring"); sleep(9); touch("hang"); sleep(4); shot("gave up")
        print("RESULT stopped ringing: \(pick() == "NOTHING")")
        // Calling out.
        print("RESULT call button: \(app.buttons["Start call"].firstMatch.exists)")
        tapIf("Start call"); inCall("called out")
        touch("ring"); sleep(6); shot("they joined")
        tapIf("Leave call"); sleep(3); touch("hang"); sleep(3)
        // Ringing after a while in the background.
        XCUIDevice.shared.press(.home); sleep(45)
        print("RESULT state after 45 s: \(app.state.rawValue) (3 is running in the background, 2 is suspended)")
        touch("ring"); sleep(8); shot("ringing in the background")
        print("RESULT system buttons: \(buttons(board))")
        let by = pick(); print("RESULT answered in: \(by)"); sleep(4); shot("answered from the background")
        app.activate(); inCall("back in the app")
        tapIf("Leave call"); sleep(3); touch("hang")
        // The setting itself.
    }
}
// again
