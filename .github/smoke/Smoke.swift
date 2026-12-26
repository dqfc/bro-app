import XCTest

final class Smoke: XCTestCase {
    let app = XCUIApplication()
    func shot(_ name: String) {
        let a = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        a.name = name
        a.lifetime = .keepAlways
        add(a)
    }
    func tap(_ label: String, last: Bool = false, wait: Double = 12) {
        let q = app.descendants(matching: .any).matching(NSPredicate(format: "label == %@ OR placeholderValue == %@", label, label))
        guard q.firstMatch.waitForExistence(timeout: wait) else { XCTFail("never saw \(label)"); shot("missing \(label)"); return }
        let all = q.allElementsBoundByIndex
        ((last ? all.last : all.first { $0.isHittable }) ?? q.firstMatch).tap()
        sleep(1)
    }
    func testEverything() {
        continueAfterFailure = true
        let env = ProcessInfo.processInfo.environment
        app.launchEnvironment = ["BRO_SERVER": "http://localhost:8787"]
        app.launch()
        sleep(4)
        shot("01-login")
        app.terminate()
        app.launchEnvironment["BRO_TOKEN"] = env["BRO_TOKEN"] ?? ""
        app.launch()
        sleep(5)
        shot("02-home")
        tap("Friends"); shot("03-friends")
        tap("Accept Priya"); tap("All Friends"); shot("04-all-friends")
        app.navigationBars.buttons.firstMatch.tap(); sleep(1)
        shot("05-back")
        tap("Bro app"); shot("05-server")
        tap("general"); sleep(2); shot("06-chat")
        let box = app.textViews.firstMatch.exists ? app.textViews.firstMatch : app.textFields.firstMatch
        box.tap(); box.typeText("hello from iPhone"); shot("07-typing")
        tap("Send"); sleep(1); shot("08-sent")
        let link = app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS 'fairly/long'")).firstMatch
        link.coordinate(withNormalizedOffset: CGVector(dx: 0.2, dy: 0.5)).press(forDuration: 1); sleep(2); shot("08b-link-options")
        XCTAssert(app.buttons["Copy link"].exists, "no Copy link")
        tap("Forward"); sleep(1); shot("08c-forward"); app.swipeDown(velocity: .fast); sleep(1)
        if app.buttons["Close"].exists { app.buttons["Close"].firstMatch.tap(); sleep(1) }
        shot("08d-chat")
        let priya = app.buttons.matching(NSPredicate(format: "label CONTAINS 'Priya'"))
        if priya.count > 0 {
            priya.element(boundBy: priya.count - 1).tap(); sleep(2); shot("08e-profile")
            if app.buttons["Servers"].exists { app.buttons["Servers"].tap(); sleep(1); shot("08f-servers"); app.buttons["Friends"].firstMatch.tap(); sleep(2); shot("08g-friends") }
            app.swipeDown(velocity: .fast); sleep(1)
            if app.buttons["Close"].exists { app.buttons["Close"].firstMatch.tap(); sleep(1) }
        }
        app.swipeDown(); app.swipeDown(velocity: .fast); app.swipeDown(velocity: .fast); sleep(2); shot("09-older")
        app.navigationBars.buttons.firstMatch.tap(); sleep(1)
        var said = URLRequest(url: URL(string: "http://localhost:8787/api/channels/\(env["SAY_CHANNEL"] ?? "")/messages")!)
        said.httpMethod = "POST"
        said.setValue("Bearer \(env["SAY_TOKEN"] ?? "")", forHTTPHeaderField: "authorization")
        said.setValue("application/json", forHTTPHeaderField: "content-type")
        said.httpBody = Data(#"{"content":"Are you coming? @olive :bro:"}"#.utf8)
        URLSession.shared.dataTask(with: said).resume()
        sleep(2); shot("09b-banner"); sleep(5)
        tap("Kitchen"); sleep(14); shot("10-voice")
        tap("Stop sharing your screen"); sleep(3); shot("10b-stopped")
        tap("Mute"); shot("11-muted"); tap("Unmute"); sleep(3); tap("Leave call"); sleep(1)
        app.navigationBars.buttons.firstMatch.tap(); sleep(1)
        tap("Settings"); shot("12-settings")
        tap("Look and sound"); tap("Test sound"); shot("13-look")
        XCTAssertEqual(app.state, .runningForeground)
    }
}
