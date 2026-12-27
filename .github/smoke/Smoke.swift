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

    func testOpening() {
        continueAfterFailure = true
        _ = open(); toDms()
        find("Direct messages").tap(); sleep(1); row("Campers").tap(); sleep(1)
        title("Campers").tap(); sleep(1)
        let field = app.collectionViews.textFields.firstMatch
        field.tap(); sleep(1)
        if app.buttons["Continue"].exists { app.buttons["Continue"].tap(); sleep(1) }
        field.typeText(" 2"); app.buttons["Save"].firstMatch.tap(); sleep(2)
        print("RESULT renamed: \(title("2026 2").exists)"); shot("renamed")

        // Changes the picture, then opens a message from someone new while the group is still being edited.
        title("Campers").tap(); sleep(1); has("Change picture").tap(); sleep(4); shot("picker")
        let photo = app.images.matching(NSPredicate(format: "label BEGINSWITH 'Photo'")).firstMatch
        print("RESULT photo: \(photo.waitForExistence(timeout: 10))"); if photo.exists { photo.tap() }
        let done = app.navigationBars["Crop picture"].buttons["Done"]
        print("RESULT crop: \(done.waitForExistence(timeout: 10))"); shot("crop"); if done.exists { done.tap() }
        sleep(3); shot("cropped")
        dm("kim", "hello from kim"); tapAt(banner("hello from kim")); check("over the edit screen", "Kim")

        // With the edit screen closed again.
        toDms(); row("Campers").tap(); sleep(1); title("Campers").tap(); sleep(1); app.buttons["Close"].firstMatch.tap(); sleep(1)
        dm("lee", "hello from lee"); tapAt(banner("hello from lee")); check("after closing it", "Lee")

        // From the list, while the notification shows and once it's gone.
        toDms(); dm("mia", "hello from mia"); _ = banner("hello from mia"); row("Mia").tap(); check("row under a banner", "Mia")
        toDms(); dm("kim", "again from kim"); sleep(7); row("Kim").tap(); check("row later", "Kim")
        toDms(); row("Lee").tap(); check("row straight after", "Lee")

        // A finger that moves a little.
        dm("mia", "wobbly mia"); let b = banner("wobbly mia")
        at(b.frame.midX, b.frame.midY).press(forDuration: 0.05, thenDragTo: at(b.frame.midX + 5, b.frame.midY + 11)); check("wobbly tap", "Mia")
        dm("kim", "held kim"); let h = banner("held kim")
        at(h.frame.midX, h.frame.midY).press(forDuration: 0.6); check("long tap", "Kim")
    }
}
