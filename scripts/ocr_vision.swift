import Foundation
import Vision
import ImageIO

// Batch subtitle OCR using the macOS Vision framework (local, no network).
//
//   ocr_vision [--langs en-US,zh-Hans] [--min-conf 0.35] [- | img...]
//
// Reads image paths from argv, or from stdin when the path list is "-".
// Emits one TSV row per recognized line: path \t y_top \t x_left \t conf \t text
// (y_top/x_left normalized 0..1, origin top-left). Images with no usable text
// emit a single row whose path field starts with "!", so "empty" and "failed"
// stay distinguishable from a missing result.

var langs = ["zh-Hans", "en-US"]
var minConf: Float = 0.35
var paths: [String] = []
var fromStdin = false

var args = Array(CommandLine.arguments.dropFirst())
while let a = args.first {
    args.removeFirst()
    switch a {
    case "--langs":   langs = args.removeFirst().split(separator: ",").map(String.init)
    case "--min-conf": minConf = Float(args.removeFirst()) ?? 0.35
    case "-":         fromStdin = true
    default:          paths.append(a)
    }
}
if fromStdin {
    let data = FileHandle.standardInput.readDataToEndOfFile()
    paths = String(data: data, encoding: .utf8)?
        .split(separator: "\n", omittingEmptySubsequences: true).map(String.init) ?? []
}

func emit(_ s: String) {
    FileHandle.standardOutput.write((s + "\n").data(using: .utf8)!)
}

// Decode one crop at a time: an episode pass carries thousands of scaled crops,
// and caching all their bitmaps is what swaps the box (and wedges Vision) at ~2k.
func loadCG(_ p: String) -> CGImage? {
    guard let src = CGImageSourceCreateWithURL(URL(fileURLWithPath: p) as CFURL, nil),
          let cg = CGImageSourceCreateImageAtIndex(src, 0, nil) else { return nil }
    return cg
}

// Vision's first request pays a model-load cost that can transiently fail;
// warm it up once so the real pass does not lose the first image.
if let first = paths.first, let cg = loadCG(first) {
    let warm = VNRecognizeTextRequest()
    warm.recognitionLevel = .accurate
    warm.recognitionLanguages = langs
    try? VNImageRequestHandler(cgImage: cg, options: [:]).perform([warm])
}

let total = paths.count
for (i, p) in paths.enumerated() {
    if i % 100 == 0 { FileHandle.standardError.write("ocr \(i)/\(total)\n".data(using: .utf8)!) }
    autoreleasepool {
        guard let cg = loadCG(p) else {
            emit("!\(p)\t\t\t-1\t@load-failed")
            return
        }
        let req = VNRecognizeTextRequest()
        req.recognitionLevel = .accurate
        req.usesLanguageCorrection = true
        req.recognitionLanguages = langs
        // Vision intermittently fails with an internal Metal error; retry before giving up.
        var attempts = 0
        var done = false
        while !done && attempts < 4 {
            attempts += 1
            do {
                try VNImageRequestHandler(cgImage: cg, options: [:]).perform([req])
                done = true
            } catch {
                usleep(UInt32(150_000 * attempts))
            }
        }
        if !done {
            emit("!\(p)\t\t\t-1\t@vision-failed")
            return
        }
        var count = 0
        for obs in req.results ?? [] {
            guard let c = obs.topCandidates(1).first, c.confidence >= minConf else { continue }
            let b = obs.boundingBox
            let text = c.string.replacingOccurrences(of: "\t", with: " ")
            emit("\(p)\t\(String(format: "%.4f", 1 - (b.minY + b.height)))\t\(String(format: "%.4f", b.minX))\t\(String(format: "%.3f", c.confidence))\t\(text)")
            count += 1
        }
        if count == 0 { emit("!\(p)\t\t\t0\t") }
    }
}
