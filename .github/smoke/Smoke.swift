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
        XCTAssert(q.firstMatch.waitForExistence(timeout: wait), "never saw \(label)")
        let all = q.allElementsBoundByIndex
        ((last ? all.last : all.first { $0.isHittable }) ?? q.firstMatch).tap()
        sleep(1)
    }
    func testEverything() {
        continueAfterFailure = false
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
        tap("Accept"); tap("All Friends"); shot("04-all-friends")
        app.navigationBars.buttons.firstMatch.tap(); sleep(1)
        shot("05-back")
        tap("Bro app"); shot("05-server")
        tap("general"); sleep(2); shot("06-chat")
        let box = app.textViews.firstMatch.exists ? app.textViews.firstMatch : app.textFields.firstMatch
        box.tap(); box.typeText("hello from iPhone"); shot("07-typing")
        tap("Send"); sleep(1); shot("08-sent")
        app.swipeDown(); app.swipeDown(velocity: .fast); app.swipeDown(velocity: .fast); sleep(2); shot("09-older")
        app.navigationBars.buttons.firstMatch.tap(); sleep(1)
        tap("Kitchen"); sleep(12); shot("10-voice")
        tap("Mute"); shot("11-muted"); tap("Unmute"); sleep(3); tap("Leave call"); sleep(1)
        app.navigationBars.buttons.firstMatch.tap(); sleep(1)
        tap("Settings"); shot("12-settings")
        tap("Look and sound"); tap("Test sound"); shot("13-look")
        XCTAssertEqual(app.state, .runningForeground)
    }
}
