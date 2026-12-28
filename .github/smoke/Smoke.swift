import XCTest

final class Smoke: XCTestCase {
    let app = XCUIApplication()
    let board = XCUIApplication(bundleIdentifier: "com.apple.springboard")
    var n = 0
    func shot(_ name: String) {
        n += 1
        let a = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        a.name = String(format: "%02d-", n) + name; a.lifetime = .keepAlways; add(a)
    }
    func button(_ text: String) -> XCUIElement { app.descendants(matching: .any).matching(NSPredicate(format: "label == %@", text)).firstMatch }
    func at(_ x: CGFloat, _ y: CGFloat) -> XCUICoordinate { app.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: x, dy: y)) }
    func touch(_ name: String) { try! Data().write(to: URL(fileURLWithPath: "/tmp/" + name)) }
    var size: CGSize { app.frame.size }

    var seen: [String: CGRect] = [:]
    @discardableResult
    func tap(_ text: String, wake: CGPoint? = nil, wait: Double = 3) -> Bool {
        let b = button(text)
        if !b.waitForExistence(timeout: wake == nil ? wait : 0.5), let wake {
            at(wake.x, wake.y).tap(); usleep(500_000)
            // Asking the simulator where things are is slow enough for the buttons to hide again.
            if let f = seen[text] { print("RESULT again \(text) \(f)"); at(f.midX, f.midY).tap(); sleep(1); return true }
        }
        guard b.waitForExistence(timeout: wait) else {
            print("RESULT MISSING \(text)"); XCTFail(text); shot("missing \(text)"); return false
        }
        let f = b.frame; seen[text] = f; print("RESULT ok \(text) \(f)"); at(f.midX, f.midY).tap(); sleep(1); return true
    }
    func drag(_ a: CGPoint, _ b: CGPoint) { at(a.x, a.y).press(forDuration: 0.05, thenDragTo: at(b.x, b.y), withVelocity: 500, thenHoldForDuration: 0.1); usleep(700_000) }

    func testCall() {
        continueAfterFailure = true
        for f in ["ring", "stopscreen", "stopcamera"] { try? FileManager.default.removeItem(atPath: "/tmp/" + f) }
        app.launchEnvironment = ["BRO_SERVER": "http://localhost:8787", "BRO_TOKEN": ProcessInfo.processInfo.environment["BRO_TOKEN"] ?? ""]
        app.launch()
        let allow = board.buttons["Allow"]
        print("RESULT loaded \(button("Direct messages").waitForExistence(timeout: 60))")
        for go in 0..<4 where allow.waitForExistence(timeout: go == 0 ? 25 : 3) { print("RESULT prompt"); allow.tap(); sleep(3) }
        shot("start"); touch("ring")
        var answered = false
        for _ in 0..<40 where !answered {
            for a in [board, app] { for l in ["Accept", "Answer"] where !answered && a.buttons[l].firstMatch.exists { a.buttons[l].firstMatch.tap(); answered = true } }
            if !answered { sleep(1) }
        }
        print("RESULT answered \(answered)"); sleep(3)
        for l in ["Allow", "OK"] where board.buttons[l].exists { board.buttons[l].tap() }
        app.activate()
        if !button("Size of the call").waitForExistence(timeout: 15) {
            print("RESULT joining by hand"); shot("by hand")
            let row = app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Kim'")).firstMatch
            if row.exists { row.tap(); sleep(2) }
            tap("Join call")
            for l in ["Allow", "OK"] where board.buttons[l].exists { board.buttons[l].tap() }
        }
        sleep(9); shot("panel")
        let handle = button("Size of the call"), wide = size.width
        func mid(_ e: XCUIElement) -> CGPoint { CGPoint(x: e.frame.midX, y: e.frame.midY) }
        guard handle.waitForExistence(timeout: 5) else { print("RESULT no handle \(app.debugDescription.prefix(3000))"); shot("no handle"); return XCTFail("handle") }
        let was = mid(handle); drag(was, CGPoint(x: was.x, y: was.y + 200)); shot("bigger"); print("RESULT handle \(was) -> \(mid(handle))")
        drag(mid(handle), CGPoint(x: was.x, y: 150)); shot("smallest"); print("RESULT handle -> \(mid(handle))")
        drag(mid(handle), CGPoint(x: was.x, y: size.height / 2))
        tap("Full screen"); shot("full")
        let centre = { CGPoint(x: self.size.width / 2, y: self.size.height / 2) }
        if !button("Show everyone").exists { tap("Focus on Kim"); shot("full one") }
        sleep(6); shot("full hidden"); at(centre().x, centre().y).tap(); usleep(600_000); shot("full shown")
        for l in ["Show everyone", "Pop out"] where button(l).exists { seen[l] = button(l).frame }
        if UIDevice.current.userInterfaceIdiom == .phone {
            tap("Turn sideways", wake: centre()); sleep(2); shot("sideways")
            tap("Turn back", wake: centre()); sleep(2); shot("upright")
        }
        tap("Show everyone", wake: centre()); shot("everyone")
        tap("Focus on Kim"); shot("picked"); if let f = button("Pop out").exists ? button("Pop out").frame : nil { seen["Pop out"] = f }; tap("Pop out", wake: centre()); sleep(1); shot("popped")
        var full = button("Full screen").frame; print("RESULT popped, full screen button \(full)")
        let grab = CGPoint(x: full.minX - 40, y: full.midY + 45); drag(grab, CGPoint(x: grab.x - 90, y: grab.y + 260)); shot("moved")
        if !button("Full screen").exists { at(grab.x - 90, grab.y + 260).tap(); sleep(1) }
        full = button("Full screen").frame; print("RESULT moved to \(full)")
        let grip = button("Window size"); print("RESULT grip \(grip.exists) \(grip.frame)")
        if grip.exists { let g = mid(grip); drag(g, CGPoint(x: g.x + 60, y: g.y + 40)); shot("popped bigger");  }
        if wide < 700 { app.navigationBars.buttons.firstMatch.tap(); sleep(1) }
        shot("popped elsewhere")
        XCUIDevice.shared.press(.home); sleep(4); shot("pip"); sleep(4); shot("pip later")
        print("RESULT windows: \(board.windows.count) pip \(board.descendants(matching: .any).matching(NSPredicate(format: "identifier CONTAINS[c] 'pip' OR label CONTAINS[c] 'picture in picture'")).allElementsBoundByIndex.prefix(5).map { "\($0.identifier)/\($0.label)/\($0.frame)" })")
        touch("stopscreen"); sleep(5); shot("pip camera"); touch("stopcamera"); sleep(5); shot("pip face")
        app.activate(); sleep(3); shot("returned")
        let spot = CGPoint(x: button("Full screen").exists ? button("Full screen").frame.minX - 20 : full.minX - 20, y: full.midY + 40)
        tap("Put the call back in its chat", wake: spot); sleep(1); shot("put back")
        tap("Leave call"); sleep(1); shot("left")
    }
}
