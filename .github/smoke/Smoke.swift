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

    func testTitles() {
        continueAfterFailure = true
        _ = open()
        app.buttons["Back"].firstMatch.tap(); sleep(1)
        find("Direct messages").tap(); sleep(1); shot("dms")
        for (what, name) in [("person", "Priya with"), ("short", "Sam"), ("group", "Campers")] {
            app.descendants(matching: .any).matching(NSPredicate(format: "label BEGINSWITH %@", name)).firstMatch.tap(); sleep(2); shot(what)
            let bar = app.navigationBars.firstMatch
            let title = bar.buttons.matching(NSPredicate(format: "label CONTAINS %@", name)).firstMatch.frame
            let back = bar.buttons["Back"].firstMatch.frame, call = bar.buttons["Start call"].firstMatch.frame
            let ok = title.width > 0 && title.minX >= back.maxX && title.maxX <= call.minX
            print("RESULT \(what): \(ok ? "fits" : "OVERLAPS") back \(back) title \(title) call \(call) screen \(app.frame.width)"); XCTAssert(ok, what)
            bar.buttons["Back"].firstMatch.tap(); sleep(1)
        }
    }
}
