// On-device speech recognition for pi-dictate with Apple's SpeechAnalyzer (macOS 26+).
// No account, no network after the one-time model download, contextual strings for code names.
//
//   apple-stt file <audio-file> [--words a,b,c] [--locale en-US]
//       → {"text": "…", "locale": "en_US"}
//   apple-stt check [--locale …]  → {"ok": true, "locale": "…"} (installs the model if needed)
//
// Adapted from pi-speech 0.1.0 (https://github.com/jkeskikangas/pi-mobile/tree/main/packages/pi-speech),
// (c) Jarno Keskikangas, MIT. See THIRD_PARTY_NOTICES.md.

import AVFoundation
import Foundation
import Speech

func emit(_ obj: [String: Any]) {
	if let data = try? JSONSerialization.data(withJSONObject: obj), let s = String(data: data, encoding: .utf8) {
		FileHandle.standardOutput.write((s + "\n").data(using: .utf8)!)
	}
}

func fail(_ message: String) -> Never {
	emit(["error": message])
	exit(1)
}

struct Options {
	var mode = ""
	var path = ""
	var words: [String] = []
	var locale: String?
}

func parse() -> Options {
	var o = Options()
	var args = Array(CommandLine.arguments.dropFirst())
	guard !args.isEmpty else { fail("usage: apple-stt file|check …") }
	o.mode = args.removeFirst()
	while !args.isEmpty {
		let a = args.removeFirst()
		switch a {
		case "--words": o.words = (args.isEmpty ? "" : args.removeFirst()).split(separator: "\n").map(String.init).filter { !$0.isEmpty }
		case "--locale": o.locale = args.isEmpty ? nil : args.removeFirst()
		default: o.path = a
		}
	}
	return o
}

func prepare(_ o: Options) async throws -> (SpeechAnalyzer, SpeechTranscriber, Locale) {
	let wanted = o.locale.map { Locale(identifier: $0) } ?? Locale.current
	guard let locale = await SpeechTranscriber.supportedLocale(equivalentTo: wanted) else {
		fail("speech recognition does not support \(wanted.identifier) on this Mac")
	}
	let transcriber = SpeechTranscriber(
		locale: locale,
		transcriptionOptions: [],
		reportingOptions: [],
		attributeOptions: []
	)
	if let request = try await AssetInventory.assetInstallationRequest(supporting: [transcriber]) {
		try await request.downloadAndInstall()
	}
	let analyzer = SpeechAnalyzer(modules: [transcriber])
	if !o.words.isEmpty {
		let context = AnalysisContext()
		context.contextualStrings[.general] = Array(o.words.prefix(100))
		try await analyzer.setContext(context)
	}
	return (analyzer, transcriber, locale)
}

func runFile(_ o: Options) async throws {
	let (analyzer, transcriber, locale) = try await prepare(o)
	let file = try AVAudioFile(forReading: URL(fileURLWithPath: o.path))
	async let text: String = transcriber.results.reduce("") { $0 + String($1.text.characters) }
	if let last = try await analyzer.analyzeSequence(from: file) {
		try await analyzer.finalizeAndFinish(through: last)
	} else {
		await analyzer.cancelAndFinishNow()
	}
	emit(["text": try await text.trimmingCharacters(in: .whitespacesAndNewlines), "locale": locale.identifier])
}

@main
struct AppleSTT {
	static func main() async {
		let o = parse()
		do {
			switch o.mode {
			case "file": try await runFile(o)
			case "check":
				let (_, _, locale) = try await prepare(o)
				emit(["ok": true, "locale": locale.identifier])
			default: fail("unknown mode \(o.mode)")
			}
		} catch {
			fail("\(error.localizedDescription)")
		}
	}
}
