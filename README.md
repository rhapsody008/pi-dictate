# pi-dictate

Push-to-talk dictation for [pi](https://github.com/earendil-works/pi-coding-agent). Press a key, speak, press it
again: the audio is cut at pauses, sent to any OpenAI-compatible speech-to-text endpoint, and the transcript is
inserted at the cursor in the editor. Nothing is sent to the agent — the text only lands in the editor for you to
edit and submit yourself.

## Requirements

- macOS (the microphone capture uses ffmpeg's `avfoundation` input; Linux and Windows inputs are wired up but
  untested).
- `ffmpeg`: `brew install ffmpeg`.
- Microphone permission for the terminal app you run pi in (System Settings > Privacy & Security > Microphone),
  then restart the terminal.
- An OpenAI-compatible STT endpoint (`POST <baseUrl>/audio/transcriptions`) and its API key in an env var.

## Install

```sh
pi install /path/to/pi-dictate                                  # from a local checkout
pi install git:github.com/rhapsody008/pi-dictate@v0.2.0         # from GitHub, pinned to a tag
pi -e /path/to/pi-dictate/index.ts                              # try it once, without installing
```

## Configuration

`~/.pi/agent/pi-dictate.json` (all keys optional; `PI_DICTATE_CONFIG` points somewhere else):

```json
{
  "baseUrl": "https://nai.yolocal.cloud/enterpriseai/v1",
  "model": "cohere-transcribe-2",
  "apiKeyEnv": "NAI_STT_API_KEY",
  "language": "en",
  "vocabulary": ["kubectl", "NKP", "NAI", "Nutanix", "Kommander"],
  "replacements": { "commander": "Kommander", "cubectyl": "kubectl" },
  "shortcut": "ctrl+shift+m"
}
```

The values above are an example only — point `baseUrl` at your own endpoint and set the key in the env var named
by `apiKeyEnv`.

| key in `pi-dictate.json` | env override | default | what it is |
| --- | --- | --- | --- |
| `baseUrl` | `PI_DICTATE_BASE_URL` | (none) | endpoint root; requests go to `<baseUrl>/audio/transcriptions` |
| `model` | `PI_DICTATE_MODEL` | (none) | model name sent with every piece |
| `apiKeyEnv` | `PI_DICTATE_API_KEY_ENV` | `PI_DICTATE_API_KEY` | name of the env var holding the API key (set to `""` for no auth) |
| `language` | `PI_DICTATE_LANGUAGE` | `""` | language hint sent as `language`; empty means let the server decide |
| `vocabulary` | `PI_DICTATE_VOCAB` (comma separated) | `[]` | names to hint through the `prompt` field; dropped if the endpoint rejects it |
| `shortcut` | `PI_DICTATE_SHORTCUT` (comma separated) | `ctrl+shift+m` | one shortcut, or an array of shortcuts, that starts or stops recording; an empty array disables the shortcut |
| `replacements` | — | `[]` | fixes for misheard words and phrases, applied to every transcribed piece (see below) |
| `pieceMinSec` | — | `50` | pieces are cut at the first pause after this much audio |
| `pieceMaxSec` | — | `75` | longest piece; with no pause it is cut at the quietest moment near this length |
| `timeoutSec` | — | `120` | per-request timeout |
| `maxMinutes` | — | `15` | recording stops (and is transcribed) by itself after this long |

Environment only:

| env | what it is |
| --- | --- |
| `PI_DICTATE_CONFIG` | config file to read instead of `~/.pi/agent/pi-dictate.json` |
| `PI_DICTATE_HOME` | state directory for kept recordings instead of `~/.pi/agent/pi-dictate` |
| `PI_DICTATE_MIC` | input device, or `file:<path>` to play a recording instead of the microphone |
| `PI_DICTATE_FFMPEG` | ffmpeg binary to use |

## Usage

- `ctrl+shift+m` starts recording, `ctrl+shift+m` again stops it and transcribes.
- `/dictate` does the same (no argument toggles recording). `/dictate` is only recognised at the start of the
  input, so use the shortcut mid-sentence.
- `/dictate cancel` discards the recording in progress.
- `/dictate retry` transcribes the newest kept recording.
- `/dictate status` shows the endpoint, model, language, key env var (name and whether it is set — never the
  value), shortcuts, replacements count, vocabulary size, ffmpeg path and how many recordings are kept.
- `/dictate` only works in the interactive terminal; outside it every subcommand refuses with a warning.

While recording, a `● REC m:ss` status and a widget with the text transcribed so far are shown. The transcript
is inserted at the cursor in the editor (it falls back to appending when pi has no `pasteToEditor`); it is never
sent.

### Fixing misheard words

Names and commands are the usual casualties of speech recognition. `replacements` maps what the model heard to
what you meant:

```json
{
  "replacements": {
    "commander": "Kommander",
    "cubectyl": "kubectl",
    "cube ctl": "kubectl",
    "cube cuttle": "kubectl"
  }
}
```

- Matching is case-insensitive, on whole words or whole phrases only (`commander` does not touch `commanders`).
- Punctuation around the match is kept.
- The longest phrase wins, so `cube ctl` is tried before `cube`.
- A list of `{ "from": "...", "to": "..." }` objects is accepted instead of an object.
- Replacements are applied to every transcribed piece, before the text reaches the editor.

`vocabulary` is still sent as the `prompt` field, and is dropped when the endpoint rejects it — but some models
ignore the prompt, which is why `replacements` exists.

### The shortcut on macOS

`ctrl+shift+m` needs a terminal that sends it with the Kitty keyboard protocol: Ghostty, kitty, WezTerm, or
iTerm2 with CSI u enabled. In terminals without it — macOS Terminal.app, for example — the key arrives as a
plain Enter, so set `shortcut` to something else (or use `/dictate`).

Ghostty note: unless the Ghostty config sets `macos-option-as-alt = true`, `alt+m` types `µ` instead of
triggering the shortcut. `alt+m` is not the default any more.

## How it works

Audio is captured from ffmpeg as 16 kHz mono s16le PCM. Recognisers that only transcribe whole recordings get
pieces: audio is cut at the first pause after `pieceMinSec` (or, with no pause, at the quietest moment of the
last 15 s once `pieceMaxSec` is reached), each piece is sent as soon as it ends, pieces are transcribed
concurrently and their text is delivered in order. Keep `pieceMaxSec` at 90 or below for servers with audio
length limits. A piece that fails is retried once; if it fails again the dictation fails as a whole.

## Failure behaviour and kept recordings

The audio is written to a WAV under `~/.pi/agent/pi-dictate/recordings/` (mode 0600) *before* the network is
waited on. If transcription fails, the editor is left untouched and the error names the file; run
`/dictate retry` to send it again. Successfully transcribed files are deleted at once; older ones are pruned
after 7 days. A recording that contains only silence is not sent — the mic is probably blocked or muted, and
the notification says so.

## Privacy

Audio goes only to the configured `baseUrl`. The API key is read from the env var named by `apiKeyEnv` and is
never logged, shown or written anywhere. Text is only ever put into the editor; `pi.sendUserMessage` and
`pi.sendMessage` are never called.

## Development

```sh
npm test                                            # unit tests (piecewise cutting, STT client, config, replacements, insert)
npm run smoke                                       # end-to-end, microphone-free, stub endpoint
npm run smoke -- --live                             # end-to-end against the configured endpoint
npm run check:ext                                   # the pi extension through a fake pi and a stub STT server
node --experimental-strip-types scripts/ext-check.ts
```

The smoke scripts generate a spoken sample with macOS `say`; set `PI_DICTATE_SAMPLE` to a 16 kHz mono WAV to
use your own.

## Credits

Parts of `src/piecewise.ts`, `src/stt.ts` and `src/mic.ts` are adapted from
[pi-speech](https://github.com/jkeskikangas/pi-mobile/tree/main/packages/pi-speech) by Jarno Keskikangas (MIT).
See `THIRD_PARTY_NOTICES.md`.
