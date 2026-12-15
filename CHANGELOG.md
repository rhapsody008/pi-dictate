# Changelog

## [0.4.1] - 2026-12-15

- README: the config example now lists the vocabulary, replacements and shortcuts tested in daily use (kube-vip, MetalLB, Prism Central, Apple's kubectl mishearings, `alt+m`).

## [0.4.0] - 2026-12-15

- Filler removal: standalone `um`, `uh`, `hmm` and friends are cut out of every transcript, with the punctuation around them tidied up. New `removeFillers` config (default `true`, `PI_DICTATE_REMOVE_FILLERS`), applied before `replacements` on both the remote and the on-device path.
- Clearer STT errors: `STT HTTP <status>: <detail or hint>`, with a hint for 401/403 (names the key env var, never the key), 404, 413, 429 and 5xx when the server gives no detail.
- Apple-only mode: with `baseUrl` and `model` both empty and `"fallback": "apple"`, dictation uses on-device recognition only; `/dictate status` shows `engine=apple-only`.
- Docs and packaging: `removeFillers` and Apple-only mode documented, requirements line for the on-device fallback, and a neutral example endpoint URL in the README.

## [0.3.0] - 2026-12-15

- Partial failures: the pieces that were transcribed are inserted with a `[…untranscribed m:ss-m:ss…]` marker where a piece failed, and only the failed spans are kept on disk.
- `/dictate retry`, and the new retry shortcut (`ctrl+shift+r`), transcribe only those spans and fill the marker in the editor.
- `retryShortcut` config (`PI_DICTATE_RETRY_SHORTCUT`) for the retry shortcut.
- `fallback: apple` (default on macOS): on-device Apple speech recognition when the endpoint is down, with a 3 s start probe.
- `npm run check:apple`: microphone-free check of the on-device recogniser.
- Default shortcuts are now `ctrl+shift+m` and `alt+m` (`alt+m` for VS Code, where `ctrl+shift+m` opens the Problems panel; needs Option as Meta).

## [0.2.0] - 2026-12-15

- `replacements` config: case-insensitive whole-word and whole-phrase fixes for misheard words, applied to every transcribed piece.
- The default shortcut is now `ctrl+shift+m`, and `shortcut` accepts a string or an array (`PI_DICTATE_SHORTCUT` is comma separated).
- The transcript is inserted at the cursor; it falls back to appending when pi has no `pasteToEditor`.
- `/dictate` subcommands refuse to run outside the interactive terminal.
- ext-check now covers cancel, status, auto-stop, the non-TUI guard and shutdown while recording.

## [0.1.0] - 2026-12-15

- Push-to-talk dictation in pi: hold `alt+m` to record, release to transcribe and insert into the editor.
- `/dictate` command to toggle recording and to retry the last kept recording.
- Piecewise transcription: audio is cut at pauses (50-75 s pieces) and each piece is sent as soon as it ends, delivered in order.
- OpenAI-compatible STT client: `POST <baseUrl>/audio/transcriptions` with a configurable model, language and API key env var; optional vocabulary prompt, dropped automatically when the endpoint rejects `prompt`.
- Configuration from `~/.pi/agent/pi-dictate.json` overlaid by `PI_DICTATE_*` environment variables.
- Microphone capture through ffmpeg, 16 kHz mono PCM.
