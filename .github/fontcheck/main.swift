import SwiftUI
import UIKit
import CoreText

let args = CommandLine.arguments
let fontUrl = URL(fileURLWithPath: args[1]), out = args[2]
var err: Unmanaged<CFError>?
print("RESULT register", CTFontManagerRegisterFontsForURL(fontUrl as CFURL, .process, &err), UIFont.fontNames(forFamilyName: "Twemoji"))
let sample = "Hey 😂 12#* ❤️ 🇨🇼 👋🏽 👨‍👩‍👧 1️⃣ ok 🫪"

func cascade(_ size: CGFloat, _ weight: UIFont.Weight = .regular) -> UIFont {
    let base = UIFont.systemFont(ofSize: size, weight: weight).fontDescriptor
    return UIFont(descriptor: base.addingAttributes([.cascadeList: [UIFontDescriptor(name: "Twemoji-Regular", size: size)]]), size: size)
}
func reversed(_ size: CGFloat) -> UIFont {
    UIFont(descriptor: UIFontDescriptor(name: "Twemoji-Regular", size: size).addingAttributes([.cascadeList: [UIFont.systemFont(ofSize: size).fontDescriptor]]), size: size)
}
func runs(_ s: String, _ size: CGFloat) -> AttributedString {
    s.reduce(into: AttributedString()) { r, c in
        var a = AttributedString(String(c))
        if c.unicodeScalars.contains(where: { $0.properties.isEmojiPresentation || $0.value == 0xFE0F || $0.value == 0x20E3 }) { a.font = .custom("Twemoji-Regular", fixedSize: size) }
        r += a
    }
}
@MainActor func save(_ name: String, _ image: UIImage?) {
    guard let image, let png = image.pngData() else { print("RESULT \(name) none"); return }
    try! png.write(to: URL(fileURLWithPath: out + "/" + name + ".png")); print("RESULT \(name) \(image.size)")
}
@MainActor func label(_ name: String, _ text: NSAttributedString) {
    save(name, UIGraphicsImageRenderer(size: CGSize(width: 520, height: 60)).image { c in
        UIColor.white.setFill(); c.fill(CGRect(x: 0, y: 0, width: 520, height: 60)); text.draw(at: CGPoint(x: 8, y: 10))
    })
}
@MainActor func view(_ name: String, _ v: some View) {
    let r = ImageRenderer(content: v.padding(8).background(.white)); r.scale = 3; save(name, r.uiImage)
}
MainActor.assumeIsolated {
    label("1-system", NSAttributedString(string: sample, attributes: [.font: UIFont.systemFont(ofSize: 28)]))
    label("2-cascade", NSAttributedString(string: sample, attributes: [.font: cascade(28)]))
    label("3-reversed", NSAttributedString(string: sample, attributes: [.font: reversed(28)]))
    let direct = NSMutableAttributedString(string: sample, attributes: [.font: UIFont.systemFont(ofSize: 28)])
    sample.enumerateSubstrings(in: sample.startIndex..., options: .byComposedCharacterSequences) { s, r, _, _ in
        if let s, s.unicodeScalars.contains(where: { $0.properties.isEmojiPresentation || $0.value == 0xFE0F }) { direct.addAttribute(.font, value: UIFont(name: "Twemoji-Regular", size: 28)!, range: NSRange(r, in: sample)) }
    }
    label("4-direct", direct)
    view("5-text-cascade", Text(sample).font(Font(cascade(28))))
    view("6-text-cascade-weight", Text(sample).font(Font(cascade(28))).fontWeight(.semibold).italic())
    view("7-text-runs", Text(runs(sample, 28)).font(.system(size: 28)))
    view("8-text-runs-bold", Text(runs(sample, 28)).font(.system(size: 28)).bold())
    view("9-text-runs-lines", VStack(alignment: .leading) { Text(runs(sample + " " + sample, 17)).font(.body); Text(sample).font(.body) }.frame(width: 260))
}
