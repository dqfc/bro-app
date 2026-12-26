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
        app.launchArguments = ["-bro.klipy-media", "<7b22676966732f746573742d676966223a207b22737263223a202268747470733a2f2f7374617469632e6b6c6970792e636f6d2f69692f39333564376162396438633632303235383061363638343231393430656338312f31342f61662f4a555973477372632e77656270222c20227072657669657755726c223a202268747470733a2f2f7374617469632e6b6c6970792e636f6d2f69692f39333564376162396438633632303235383061363638343231393430656338312f31342f61662f53453732343730772e77656270222c20227769647468223a203439382c2022686569676874223a203439382c2022766964656f223a202268747470733a2f2f7374617469632e6b6c6970792e636f6d2f69692f39333564376162396438633632303235383061363638343231393430656338312f31342f61662f56366461384177692e6d7034222c202270726576696577566964656f223a202268747470733a2f2f7374617469632e6b6c6970792e636f6d2f69692f39333564376162396438633632303235383061363638343231393430656338312f31342f61662f33633254716431532e6d7034227d7d>"]
        app.launch()
        let alert = XCUIApplication(bundleIdentifier: "com.apple.springboard").buttons["Allow"]
        if alert.waitForExistence(timeout: 5) { alert.tap(); sleep(1) }
        if !find("general").waitForExistence(timeout: 4) || !find("general").isHittable { find("Bro app").tap(); sleep(1) }
        shot("list"); find("general").tap()
        let plain = find("Plain two")
        if !plain.waitForExistence(timeout: 10) { print("RESULT no messages"); shot("lost") }
        return plain
    }

    func testSwipes() {
        continueAfterFailure = true
        let plain = open()
        sleep(3); shot("gif-1"); usleep(400_000); shot("gif-2")
        let bar = app.descendants(matching: .any).matching(NSPredicate(format: "label BEGINSWITH 'Replying to'")).firstMatch
        func swipe(_ what: String, _ text: String, _ from: CGFloat, _ to: CGFloat, _ speed: XCUIGestureVelocity) {
            let el = app.descendants(matching: .any).matching(NSPredicate(format: "label BEGINSWITH %@", text)).firstMatch
            guard el.exists else { print("RESULT \(what): not on screen"); return }
            let y = el.frame.midY
            at(from, y).press(forDuration: 0.03, thenDragTo: at(to, y + 4), withVelocity: speed, thenHoldForDuration: 0)
            let ok = bar.waitForExistence(timeout: 1.5)
            print("RESULT \(what): \(ok ? "replies" : "NOTHING")"); XCTAssert(ok, what)
            if ok { app.buttons["Cancel"].firstMatch.tap(); usleep(500_000) } else { shot(what) }
        }
        swipe("on text", "Plain two", 130, 20, .default)
        swipe("beside text", "Plain two", 330, 130, .default)
        swipe("fast", "Plain two", 330, 130, .fast)
        swipe("slow", "Plain two", 330, 200, .slow)
        swipe("long text", "A longer plain", 250, 90, .default)
        swipe("on a GIF", "test-gif", 250, 90, .default)
        let before = plain.frame.minY
        at(330, 300).press(forDuration: 0.03, thenDragTo: at(335, 500), withVelocity: .default, thenHoldForDuration: 0.1)
        let moved = !plain.isHittable || abs(plain.frame.minY - before) > 60
        print("RESULT scrolling beside text: \(moved ? "works" : "STUCK")"); XCTAssert(moved); shot("scrolled")
    }

    func testHolding() {
        continueAfterFailure = true
        let plain = open()
        at(330, plain.frame.midY).press(forDuration: 0.8); sleep(1)
        let ok = app.buttons["Forward"].exists
        print("RESULT holding: \(ok ? "works" : "NOTHING")"); XCTAssert(ok); shot("held")
    }
}
