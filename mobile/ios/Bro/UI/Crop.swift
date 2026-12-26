import SwiftUI

/** A part of a picture, in fractions of its width and height. */
struct CropBox: Equatable {
    var x: CGFloat = 0
    var y: CGFloat = 0
    var w: CGFloat = 1
    var h: CGFloat = 1

    struct Corner: Identifiable {
        var left: Bool
        var top: Bool
        var id: Int { (left ? 0 : 1) + (top ? 0 : 2) }
        static let all = [Corner(left: true, top: true), Corner(left: false, top: true), Corner(left: true, top: false), Corner(left: false, top: false)]
    }

    /** The largest centred box. `ratio` is the box's width over its height, both as fractions. */
    static func centred(_ ratio: CGFloat?) -> CropBox {
        guard let ratio else { return CropBox() }
        let w = min(1, ratio)
        let h = min(1, 1 / ratio)
        return CropBox(x: (1 - w) / 2, y: (1 - h) / 2, w: w, h: h)
    }

    func moved(_ dx: CGFloat, _ dy: CGFloat) -> CropBox {
        CropBox(x: min(max(x + dx, 0), 1 - w), y: min(max(y + dy, 0), 1 - h), w: w, h: h)
    }

    /** Drags one corner by this much. The opposite corner stays where it is. */
    func dragged(_ corner: Corner, _ dx: CGFloat, _ dy: CGFloat, ratio: CGFloat?, least: CGFloat) -> CropBox {
        let roomW = corner.left ? x + w : 1 - x
        let roomH = corner.top ? y + h : 1 - y
        var newW = min(max(w + (corner.left ? -dx : dx), min(least, roomW)), roomW)
        var newH = min(max(h + (corner.top ? -dy : dy), min(least, roomH)), roomH)
        if let ratio {
            newW = min(max(newW, newH * ratio), roomW, roomH * ratio)
            newH = newW / ratio
        }
        return CropBox(x: corner.left ? x + w - newW : x, y: corner.top ? y + h - newH : y, w: newW, h: newH)
    }
}

/** A picture waiting to be cropped. */
struct Cropping: Identifiable {
    let id = UUID()
    var url: URL
}

/** Picks part of a picture. With `shape`, the box keeps that shape. The result fits inside `limit`. */
struct CropView: View {
    var url: URL
    var shape: CGSize?
    var limit = CGSize(width: 4096, height: 4096)
    var start: CropBox?
    var done: (PickedFile, CropBox) -> Void

    @Environment(\.dismiss) private var dismiss
    @State private var image: UIImage?
    @State private var box = CropBox()
    @State private var from: CropBox?
    @State private var error: String?

    private var ratio: CGFloat? {
        guard let shape, let image else { return nil }
        return shape.width / shape.height * image.size.height / image.size.width
    }

    var body: some View {
        NavigationStack {
            GeometryReader { area in
                if let image {
                    let scale = min(area.size.width / image.size.width, area.size.height / image.size.height)
                    editor(image, CGSize(width: image.size.width * scale, height: image.size.height * scale))
                        .position(x: area.size.width / 2, y: area.size.height / 2)
                }
            }
            .padding(24)
            .background(Color.black)
            .overlay { if let error { Text(error).foregroundStyle(.white).padding() } }
            .navigationTitle("Crop picture")
            .navigationBarTitleDisplayMode(.inline)
            .toolbarBackground(.visible, for: .navigationBar)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) { Button("Done", action: finish).disabled(image == nil) }
            }
            .safeAreaInset(edge: .bottom) {
                if shape == nil {
                    Button("Whole picture") { box = CropBox() }
                        .foregroundStyle(.white)
                        .padding(14)
                        .frame(maxWidth: .infinity)
                        .background(Color.black)
                }
            }
        }
        .task {
            guard let full = UIImage(contentsOfFile: url.path), full.size.width > 0, full.size.height > 0 else {
                error = "That picture couldn't be opened"
                return
            }
            // The screen doesn't need every pixel of a large photo.
            let scale = min(1, 1600 / max(full.size.width, full.size.height))
            let size = CGSize(width: max(1, full.size.width * scale), height: max(1, full.size.height * scale))
            image = await full.byPreparingThumbnail(ofSize: size) ?? full
            box = start ?? .centred(ratio)
        }
    }

    private func editor(_ image: UIImage, _ size: CGSize) -> some View {
        let frame = CGRect(x: box.x * size.width, y: box.y * size.height, width: box.w * size.width, height: box.h * size.height)
        return ZStack(alignment: .topLeading) {
            Image(uiImage: image).resizable().frame(width: size.width, height: size.height)
            Path { path in
                path.addRect(CGRect(origin: .zero, size: size))
                path.addRect(frame)
            }
            .fill(Color.black.opacity(0.65), style: FillStyle(eoFill: true))
            .allowsHitTesting(false)
            Rectangle()
                .strokeBorder(.white, lineWidth: 2)
                .frame(width: frame.width, height: frame.height)
                .contentShape(Rectangle())
                .gesture(drag(nil, size))
                .offset(x: frame.minX, y: frame.minY)
                .accessibilityLabel("Part to keep")
            ForEach(CropBox.Corner.all) { corner in
                Circle()
                    .fill(.white)
                    .frame(width: 18, height: 18)
                    .frame(width: 48, height: 48)
                    .contentShape(Rectangle())
                    .gesture(drag(corner, size))
                    .offset(x: (corner.left ? frame.minX : frame.maxX) - 24, y: (corner.top ? frame.minY : frame.maxY) - 24)
                    .accessibilityHidden(true)
            }
        }
        .frame(width: size.width, height: size.height, alignment: .topLeading)
    }

    private func drag(_ corner: CropBox.Corner?, _ size: CGSize) -> some Gesture {
        // Measured on the screen, because the box moves under the finger.
        DragGesture(minimumDistance: 0, coordinateSpace: .global)
            .onChanged { value in
                let began = from ?? box
                from = began
                let dx = value.translation.width / size.width
                let dy = value.translation.height / size.height
                if let corner {
                    box = began.dragged(corner, dx, dy, ratio: ratio, least: 56 / max(size.width, 56))
                } else {
                    box = began.moved(dx, dy)
                }
            }
            .onEnded { _ in from = nil }
    }

    private func finish() {
        do {
            let file = try Files.cut(url, box, within: shape ?? limit)
            dismiss()
            done(file, box)
        } catch {
            self.error = errorText(error)
        }
    }
}
