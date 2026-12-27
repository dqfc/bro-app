import AVFoundation

/** Makes a video small enough to send. */
enum Shrink {
    /** What fits in the space there is. Longer videos get a smaller picture instead of a blocky one. */
    private struct Plan {
        var side: CGFloat
        var video: Int
        var audio: Int
        var channels: Int

        init?(seconds: Double, bytes: Double) {
            let total = bytes * 8 / seconds
            audio = total > 500_000 ? 96_000 : total > 200_000 ? 64_000 : 32_000
            channels = audio == 32_000 ? 1 : 2
            video = Int(min(2_500_000, total)) - audio
            side = video >= 700_000 ? 640 : video >= 350_000 ? 480 : 360
            if video < 100_000 { return nil }
        }
    }

    static func video(_ source: URL, progress: @escaping @MainActor (Double) -> Void) async throws -> URL {
        let asset = AVURLAsset(url: source)
        guard let track = try? await asset.loadTracks(withMediaType: .video).first,
              let length = try? await asset.load(.duration), length.seconds > 0
        else { throw ApiError(status: 413, message: "Files can be up to 50 MB, and this video can't be shrunk") }

        var room = 0.94
        for _ in 0..<4 {
            guard let plan = Plan(seconds: length.seconds, bytes: Double(Limits.uploadBytes) * room) else {
                throw ApiError(status: 413, message: "That video is too long to fit in 50 MB")
            }
            let out = try Files.temporary("\(source.deletingPathExtension().lastPathComponent).mp4")
            do {
                try await write(asset, track, length.seconds, plan, to: out, progress)
            } catch {
                try? FileManager.default.removeItem(at: out)
                if error is CancellationError { throw error }
                print("Couldn't shrink a video:", error)
                throw ApiError(status: 0, message: "Couldn't shrink that video")
            }
            let size = Files.size(out)
            if size <= Limits.uploadBytes { return out }
            // It came out larger than asked for, so ask for less.
            try? FileManager.default.removeItem(at: out)
            room *= 0.94 * Double(Limits.uploadBytes) / Double(size)
        }
        throw ApiError(status: 413, message: "Couldn't get that video under 50 MB")
    }

    private static func write(
        _ asset: AVAsset, _ track: AVAssetTrack, _ seconds: Double, _ plan: Plan, to out: URL, _ progress: @escaping @MainActor (Double) -> Void
    ) async throws {
        let (size, turn) = try await track.load(.naturalSize, .preferredTransform)
        guard size.width > 0, size.height > 0 else { throw URLError(.cannotDecodeContentData) }
        let scale = min(1, plan.side / min(size.width, size.height))
        let reader = try AVAssetReader(asset: asset)
        let writer = try AVAssetWriter(outputURL: out, fileType: .mp4)
        writer.shouldOptimizeForNetworkUse = true

        let frames = AVAssetReaderTrackOutput(track: track, outputSettings: [
            kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange,
        ])
        frames.alwaysCopiesSampleData = false
        let picture = AVAssetWriterInput(mediaType: .video, outputSettings: [
            AVVideoCodecKey: AVVideoCodecType.h264,
            // Encoders need even numbers.
            AVVideoWidthKey: max(2, Int((size.width * scale / 2).rounded()) * 2),
            AVVideoHeightKey: max(2, Int((size.height * scale / 2).rounded()) * 2),
            AVVideoScalingModeKey: AVVideoScalingModeResize,
            // HDR would look washed out in most browsers.
            AVVideoColorPropertiesKey: [
                AVVideoColorPrimariesKey: AVVideoColorPrimaries_ITU_R_709_2,
                AVVideoTransferFunctionKey: AVVideoTransferFunction_ITU_R_709_2,
                AVVideoYCbCrMatrixKey: AVVideoYCbCrMatrix_ITU_R_709_2,
            ],
            AVVideoCompressionPropertiesKey: [
                AVVideoAverageBitRateKey: plan.video,
                AVVideoProfileLevelKey: AVVideoProfileLevelH264HighAutoLevel,
                AVVideoMaxKeyFrameIntervalDurationKey: 4,
            ],
        ])
        picture.transform = turn
        picture.expectsMediaDataInRealTime = false
        guard reader.canAdd(frames), writer.canAdd(picture) else { throw URLError(.cannotDecodeContentData) }
        reader.add(frames)
        writer.add(picture)
        let video = Pump(frames, picture, writer, most: 30)
        var pumps = [video]

        if let sound = try await playableSound(asset) {
            // Newer iPhones also record a surround track, which only Apple's own players understand.
            let samples = AVAssetReaderAudioMixOutput(audioTracks: [sound], audioSettings: [
                AVFormatIDKey: kAudioFormatLinearPCM, AVSampleRateKey: 44_100, AVNumberOfChannelsKey: plan.channels,
                AVLinearPCMBitDepthKey: 16, AVLinearPCMIsFloatKey: false, AVLinearPCMIsBigEndianKey: false, AVLinearPCMIsNonInterleaved: false,
            ])
            var settings: [String: Any] = [AVFormatIDKey: kAudioFormatMPEG4AAC, AVSampleRateKey: 44_100, AVNumberOfChannelsKey: plan.channels, AVEncoderBitRateKey: plan.audio]
            if !writer.canApply(outputSettings: settings, forMediaType: .audio) { settings[AVEncoderBitRateKey] = nil }
            let input = AVAssetWriterInput(mediaType: .audio, outputSettings: settings)
            input.expectsMediaDataInRealTime = false
            if reader.canAdd(samples), writer.canAdd(input) {
                reader.add(samples)
                writer.add(input)
                pumps.append(Pump(samples, input, writer, most: nil))
            }
        }

        guard reader.startReading() else { throw reader.error ?? URLError(.cannotDecodeContentData) }
        guard writer.startWriting() else { throw writer.error ?? URLError(.cannotCreateFile) }
        writer.startSession(atSourceTime: .zero)
        for pump in pumps { pump.start() }
        do {
            while !pumps.allSatisfy(\.over) {
                if writer.status != .writing { throw writer.error ?? URLError(.cannotWriteToFile) }
                await progress(min(1, max(0, video.reached / seconds)))
                try await Task.sleep(for: .milliseconds(200))
            }
            if reader.status == .failed { throw reader.error ?? URLError(.cannotDecodeContentData) }
            if writer.status != .writing { throw writer.error ?? URLError(.cannotWriteToFile) }
        } catch {
            // Neither may be cancelled while it's being used.
            for pump in pumps { await pump.stop() }
            reader.cancelReading()
            if writer.status == .writing { writer.cancelWriting() }
            throw error
        }
        await writer.finishWriting()
        if writer.status != .completed { throw writer.error ?? URLError(.cannotWriteToFile) }
    }

    private static func playableSound(_ asset: AVAsset) async throws -> AVAssetTrack? {
        for track in try await asset.loadTracks(withMediaType: .audio) {
            if try await track.load(.isDecodable) { return track }
        }
        return nil
    }
}

/** Moves one track from the old file to the new one. */
private final class Pump: @unchecked Sendable {
    private let output: AVAssetReaderOutput
    private let input: AVAssetWriterInput
    private let writer: AVAssetWriter
    /** The least time between frames, a little under so uneven ones aren't lost. */
    private let gap: Double?
    private let queue = DispatchQueue(label: "app.bro.shrink")
    private let lock = NSLock()
    private var isOver = false
    private var time = -Double.infinity

    init(_ output: AVAssetReaderOutput, _ input: AVAssetWriterInput, _ writer: AVAssetWriter, most rate: Double?) {
        self.output = output
        self.input = input
        self.writer = writer
        gap = rate.map { 1 / $0 - 0.008 }
    }

    var over: Bool { lock.withLock { isOver } }
    /** How far it has got, in seconds. */
    var reached: Double { lock.withLock { time.isFinite ? time : 0 } }

    func start() {
        input.requestMediaDataWhenReady(on: queue) { [self] in
            while !over, input.isReadyForMoreMediaData {
                guard let next = output.copyNextSampleBuffer() else {
                    if writer.status == .writing { input.markAsFinished() }
                    return finish()
                }
                let at = CMSampleBufferGetPresentationTimeStamp(next).seconds
                if let gap, at.isFinite, at - lock.withLock({ time }) < gap { continue }
                if at.isFinite { lock.withLock { time = at } }
                if !input.append(next) { return finish() }
            }
        }
    }

    private func finish() { lock.withLock { isOver = true } }

    /** Returns once nothing is using the files. */
    func stop() async {
        finish()
        await withCheckedContinuation { done in queue.async { done.resume() } }
    }
}
