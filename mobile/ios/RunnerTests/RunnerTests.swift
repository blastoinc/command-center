import XCTest

final class RunnerTests: XCTestCase {
    func testDisplayName() {
        XCTAssertEqual(Bundle.main.object(forInfoDictionaryKey: "CFBundleDisplayName") as? String, "Command Center Mobile")
    }
}
