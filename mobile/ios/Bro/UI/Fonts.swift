import SwiftUI
import UIKit

/**
 The system font with Twemoji for its emoji, so they look the same on every
 device. Weights have to be part of the font: SwiftUI's own `bold` and
 `fontWeight` swap in a font that goes back to Apple's emoji.
 */
extension UIFont {
    static func bro(size: CGFloat, _ weight: UIFont.Weight = .regular, italic: Bool = false, mono: Bool = false) -> UIFont {
        let base = mono ? UIFont.monospacedSystemFont(ofSize: size, weight: weight) : UIFont.systemFont(ofSize: size, weight: weight)
        let slanted = italic ? base.fontDescriptor.withSymbolicTraits(base.fontDescriptor.symbolicTraits.union(.traitItalic)) : nil
        let emoji = UIFontDescriptor(name: "Twemoji-Regular", size: size)
        return UIFont(descriptor: (slanted ?? base.fontDescriptor).addingAttributes([.cascadeList: [emoji]]), size: size)
    }

    /** Follows the text size set on the phone. */
    static func bro(_ style: UIFont.TextStyle, _ weight: UIFont.Weight? = nil, italic: Bool = false, mono: Bool = false) -> UIFont {
        let size = UIFont.preferredFont(forTextStyle: style).pointSize
        return bro(size: mono ? size * 0.92 : size, weight ?? (style == .headline ? .semibold : .regular), italic: italic, mono: mono)
    }

    /** For the parts of the screen that UIKit draws. */
    static func useTwemoji() {
        UINavigationBar.appearance().titleTextAttributes = [.font: UIFont.bro(.headline)]
        UITextField.appearance(whenContainedInInstancesOf: [UISearchBar.self]).font = .bro(.body)
    }
}

extension Font {
    static func bro(_ style: UIFont.TextStyle, _ weight: UIFont.Weight? = nil) -> Font { Font(UIFont.bro(style, weight)) }
    static func bro(size: CGFloat, _ weight: UIFont.Weight = .regular) -> Font { Font(UIFont.bro(size: size, weight)) }
}
