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

    func edit() { row("Campers").tap(); sleep(1); title("Campers").tap(); sleep(1) }
    func pick() {
        let photo = app.images.matching(NSPredicate(format: "label BEGINSWITH 'Photo,'")).firstMatch
        print("RESULT photo: \(photo.waitForExistence(timeout: 15)) \(photo.exists ? photo.label : "")"); if photo.exists { tapAt(photo) }
        print("RESULT crop: \(app.navigationBars["Crop picture"].buttons["Done"].waitForExistence(timeout: 12))")
    }
    func type(_ f: XCUIElement, _ what: String, _ text: String) {
        for go in 1...4 {
            f.tap(); sleep(5)
            if app.keyboards.firstMatch.exists { print("RESULT \(what): keyboard stayed, go \(go)"); f.typeText(text); return }
            print("RESULT \(what): KEYBOARD CLOSED, go \(go)")
        }
    }
    func testAccounts() {
        continueAfterFailure = true
        _ = open(); toDms()
        has("Olive").firstMatch.tap(); sleep(1); app.buttons["Switch account"].firstMatch.tap(); sleep(1)
        app.buttons["Add an account"].firstMatch.tap(); sleep(2); shot("form")
        let name = "alt\(Int(Date().timeIntervalSince1970) % 100000)"
        type(app.textFields["Username"].firstMatch, "username", name)
        type(app.textFields["Display name"].firstMatch, "display name", "Second me")
        type(app.secureTextFields["Password"].firstMatch, "password", "password123"); shot("add account")
        app.buttons["Create account"].firstMatch.tap(); sleep(5); shot("second account")
        let there = has("Second me").exists; print("RESULT new account: \(there)"); XCTAssert(there)
        has("Second me").firstMatch.tap(); sleep(1); app.buttons["Switch account"].firstMatch.tap(); sleep(1); shot("two accounts")
        has("@olive").firstMatch.tap(); sleep(4); shot("back")
        let back = has("Olive").exists && !has("Second me").exists; print("RESULT back again: \(back)"); XCTAssert(back)
        toRemove()
    }
    func toRemove() {
        find("Direct messages").tap(); sleep(1); row("Campers").tap(); sleep(1); title("Campers").tap(); sleep(1); app.swipeUp(); sleep(1)
        let all = app.buttons.matching(identifier: "Remove"); print("RESULT remove buttons: \(all.count)"); all.element(boundBy: all.count - 1).tap(); sleep(1); shot("ask")
        app.alerts.buttons["Remove"].firstMatch.tap(); sleep(3); shot("removed"); print("RESULT people left: \(app.buttons.matching(identifier: "Remove").count - 1)")
    }
}
