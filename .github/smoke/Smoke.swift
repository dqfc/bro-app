import XCTest

final class Smoke: XCTestCase {
    let app = XCUIApplication()
    func shot(_ name: String) {
        let a = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        a.name = name; a.lifetime = .keepAlways; add(a)
    }
    func find(_ text: String) -> XCUIElement { app.descendants(matching: .any).matching(NSPredicate(format: "label == %@", text)).firstMatch }
    func at(_ x: CGFloat, _ y: CGFloat) -> XCUICoordinate { app.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: x, dy: y)) }

    func run(_ variant: String) {
        continueAfterFailure = true
        app.launchEnvironment = ["BRO_SERVER": "http://localhost:8787", "BRO_TOKEN": ProcessInfo.processInfo.environment["BRO_TOKEN"] ?? "", "BRO_SWIPE": variant]
        app.launch()
        let alert = XCUIApplication(bundleIdentifier: "com.apple.springboard").buttons["Allow"]
        if alert.waitForExistence(timeout: 5) { alert.tap() }
        for name in ["Bro app", "general"] {
            guard find(name).waitForExistence(timeout: 10) else { print("RESULT \(variant) never saw \(name)"); shot("\(variant)-lost"); return }
            find(name).tap(); sleep(1)
        }
        let plain = find("Plain two")
        guard plain.waitForExistence(timeout: 10) else { print("RESULT \(variant) no messages"); shot("\(variant)-lost"); return }
        shot("\(variant)-chat")
        let bar = app.descendants(matching: .any).matching(NSPredicate(format: "label BEGINSWITH 'Replying to'")).firstMatch
        func swipe(_ what: String, _ text: String, _ from: CGFloat, _ to: CGFloat, _ speed: XCUIGestureVelocity) {
            let el = app.descendants(matching: .any).matching(NSPredicate(format: "label BEGINSWITH %@", text)).firstMatch
            guard el.exists else { print("RESULT \(variant) \(what): not on screen"); return }
            let y = el.frame.midY
            at(from, y).press(forDuration: 0.03, thenDragTo: at(to, y + 4), withVelocity: speed, thenHoldForDuration: 0)
            let ok = bar.waitForExistence(timeout: 1.5)
            print("RESULT \(variant) \(what): \(ok ? "replies" : "NOTHING")")
            if ok { app.buttons["Cancel"].firstMatch.tap(); usleep(500_000) } else { shot("\(variant)-\(what)") }
        }
        swipe("on text", "Plain two", 130, 20, .default)
        swipe("beside text", "Plain two", 330, 130, .default)
        swipe("fast", "Plain two", 330, 130, .fast)
        swipe("slow", "Plain two", 330, 200, .slow)
        swipe("long text", "A longer plain", 250, 90, .default)
        swipe("link", "https://example.com/a/fairly", 200, 60, .default)
        let before = plain.frame.minY
        at(200, before).press(forDuration: 0.03, thenDragTo: at(205, before + 0 - 250), withVelocity: .default, thenHoldForDuration: 0.1)
        at(200, 300).press(forDuration: 0.03, thenDragTo: at(205, 500), withVelocity: .default, thenHoldForDuration: 0.1)
        print("RESULT \(variant) scrolling: \(!plain.isHittable || abs(plain.frame.minY - before) > 60 ? "works" : "STUCK")")
        app.terminate(); app.launch(); _ = find("Bro app").waitForExistence(timeout: 10); find("Bro app").tap(); sleep(1); find("general").tap(); _ = plain.waitForExistence(timeout: 8)
        at(200, plain.frame.midY).press(forDuration: 0.8); sleep(1)
        print("RESULT \(variant) holding: \(app.buttons["Forward"].exists ? "works" : "NOTHING")")
    }

    func test1() { run("now") }
    func test2() { run("simul") }
    func test3() { run("first") }
    func test4() { run("outer") }
    func test5() { run("drag") }
}
