import Foundation
import Network

/**
 How the screen gets from the broadcast extension to the app. They're separate
 programs, and sharing storage needs a paid Apple account, so they talk over a
 connection that never leaves the phone.

 Each frame is a header of four numbers, then the picture: every row of
 brightness, then every row of colour (NV12).
 */
enum ScreenLink {
    static let port: NWEndpoint.Port = 47613
    static let headerSize = 16
    static let maxSide = 4096

    struct Header {
        var width: Int
        var height: Int
        var orientation: Int
        var length: Int { width * height * 3 / 2 }

        private static let magic: UInt32 = 0x42524F31

        init(width: Int, height: Int, orientation: Int) {
            self.width = width
            self.height = height
            self.orientation = orientation
        }

        init?(_ data: Data) {
            guard data.count == ScreenLink.headerSize else { return nil }
            let n = (0..<4).map { i in data.dropFirst(i * 4).prefix(4).reduce(UInt32(0)) { $0 << 8 | UInt32($1) } }
            guard n[0] == Self.magic, (2...UInt32(ScreenLink.maxSide)).contains(n[1]), (2...UInt32(ScreenLink.maxSide)).contains(n[2]), n[1] % 2 == 0, n[2] % 2 == 0 else { return nil }
            self.init(width: Int(n[1]), height: Int(n[2]), orientation: Int(n[3]))
        }

        var data: Data {
            var out = Data(capacity: ScreenLink.headerSize)
            for n in [Self.magic, UInt32(width), UInt32(height), UInt32(orientation)] {
                withUnsafeBytes(of: n.bigEndian) { out.append(contentsOf: $0) }
            }
            return out
        }
    }
}
