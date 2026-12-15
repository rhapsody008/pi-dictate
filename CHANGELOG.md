# Changelog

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
