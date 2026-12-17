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
- An OpenAI-compatible STT endpoint (`POST <baseUrl>/audio/transcriptions`) and its API key in an env var —
  or, with no endpoint configured, on-device recognition only (see `Apple-only mode` below).
- Optional on-device fallback / Apple-only mode: macOS 26+, and the Xcode Command Line Tools for `swiftc`
  (`xcode-select --install`). The Swift helper is compiled on first use.

## Install

```sh
pi install /path/to/pi-dictate                                  # from a local checkout
pi install git:github.com/rhapsody008/pi-dictate@v0.4.1         # from GitHub, pinned to a tag
pi -e /path/to/pi-dictate/index.ts                              # try it once, without installing
```

## Configuration

`~/.pi/agent/pi-dictate.json` (all keys optional; `PI_DICTATE_CONFIG` points somewhere else):

```json
{
  "baseUrl": "https://nai.example.com/enterpriseai/v1",
  "model": "cohere-transcribe-2",
  "apiKeyEnv": "NAI_STT_API_KEY",
  "language": "en",
  "vocabulary": ["kubectl", "NKP", "NAI", "Nutanix", "Kommander", "kube-vip", "MetalLB", "Prism Central", "pi-dictate"],
  "replacements": {
    "commander": "Kommander",
    "cubectyl": "kubectl",
    "cube ctl": "kubectl",
    "cube cuttle": "kubectl",
    "q bechtel": "kubectl",
    "cube bechtel": "kubectl",
    "copy vip": "kube-vip",
    "kube vip": "kube-vip",
    "meta lb": "MetalLB",
    "metal lb": "MetalLB",
    "pydictate": "pi-dictate",
    "py dictate": "pi-dictate"
  },
  "removeFillers": true,
  "shortcut": ["ctrl+shift+m", "alt+m"],
  "retryShortcut": "ctrl+shift+r",
  "fallback": "apple"
}
```

The values above are an example only: `baseUrl` is a Nutanix Enterprise AI deployment, and any OpenAI-compatible
endpoint works — point it at your own and set the key in the env var named by `apiKeyEnv`. Leave `baseUrl` and
`model` out altogether to dictate with on-device recognition only (see `Apple-only mode`).

| key in `pi-dictate.json` | env override | default | what it is |
| --- | --- | --- | --- |
| `baseUrl` | `PI_DICTATE_BASE_URL` | (none) | endpoint root; requests go to `<baseUrl>/audio/transcriptions` |
| `model` | `PI_DICTATE_MODEL` | (none) | model name sent with every piece |
| `apiKeyEnv` | `PI_DICTATE_API_KEY_ENV` | `PI_DICTATE_API_KEY` | name of the env var holding the API key (set to `""` for no auth) |
| `language` | `PI_DICTATE_LANGUAGE` | `""` | language hint sent as `language`; empty means let the server decide (for the on-device fallback it is the locale; see below) |
| `vocabulary` | `PI_DICTATE_VOCAB` (comma separated) | `[]` | names to hint through the `prompt` field; dropped if the endpoint rejects it |
| `shortcut` | `PI_DICTATE_SHORTCUT` (comma separated) | `["ctrl+shift+m", "alt+m"]` | one shortcut, or an array of shortcuts, that starts or stops recording; an empty array disables the shortcut |
| `retryShortcut` | `PI_DICTATE_RETRY_SHORTCUT` (comma separated) | `ctrl+shift+r` | one shortcut, or an array, that retries the untranscribed spans; an empty array disables it |
| `fallback` | `PI_DICTATE_FALLBACK` | `apple` on macOS, `none` elsewhere | on-device fallback when the endpoint is down: `apple` (macOS 26+) or `none`; set `"fallback": "none"` to disable |
| `replacements` | — | `[]` | fixes for misheard words and phrases, applied to every transcribed piece (see below) |
| `removeFillers` | `PI_DICTATE_REMOVE_FILLERS` (`0`/`false`/`no`/`off` turns it off) | `true` | cuts standalone filler words (`um`, `uh`, `hmm`, ...) out of every transcript (see below) |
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

- `ctrl+shift+m` (or `alt+m`) starts recording, the same key again stops it and transcribes.
- `/dictate` does the same (no argument toggles recording). `/dictate` is only recognised at the start of the
  input, so use the shortcut mid-sentence.
- `/dictate cancel` discards the recording in progress.
- `ctrl+shift+r` retries the untranscribed spans left by a partial failure, filling their markers in the editor
  (see `Failure behaviour and kept recordings`).
- `/dictate retry` transcribes the newest kept recording, or only the failed spans of a partial failure.
- `/dictate status` shows the engine (`remote`, or `apple-only` with no endpoint configured), endpoint, model,
  language, key env var (name and whether it is set — never the value), shortcuts, replacements count,
  `removeFillers`, vocabulary size, fallback (and why it is off, if it is), ffmpeg path and how many recordings
  are kept.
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
    "cube cuttle": "kubectl",
    "q bechtel": "kubectl",
    "cube bechtel": "kubectl",
    "copy vip": "kube-vip",
    "meta lb": "MetalLB"
  }
}
```

These come from real use: Cohere Transcribe on NAI heard `cubectyl`, `copy vip` and `meta lb`; Apple's
on-device recogniser heard `Q Bechtel` / `cube Bechtel` for kubectl. Add your own as you spot them.

- Matching is case-insensitive, on whole words or whole phrases only (`commander` does not touch `commanders`).
- Punctuation around the match is kept.
- The longest phrase wins, so `cube ctl` is tried before `cube`.
- A list of `{ "from": "...", "to": "..." }` objects is accepted instead of an object.
- Replacements are applied to every transcribed piece, before the text reaches the editor.

`vocabulary` is still sent as the `prompt` field, and is dropped when the endpoint rejects it — but some models
ignore the prompt, which is why `replacements` exists.

### Removing "um" and "uh"

`removeFillers` (on by default, `"removeFillers": false` or `PI_DICTATE_REMOVE_FILLERS=0` to turn it off) cuts
standalone filler words out of every transcript: `um`, `umm`, `uh`, `uhh`, `uhm`, `hmm`, `hm`, `mm`, `mhm`, `erm`.
`ah`, `er`, `oh` and `like` are left alone — they are too often real words. The punctuation and spacing around a
removed filler are tidied up (`Okay, um, testing` becomes `Okay, testing`), and the next word is capitalised when
the filler started a sentence (`Um, let me see` becomes `Let me see`). Fillers are removed before `replacements`
are applied.

### The shortcut on macOS

`ctrl+shift+m` needs a terminal that sends it with the Kitty keyboard protocol: Ghostty, kitty, WezTerm, or
iTerm2 with CSI u enabled. In terminals without it — macOS Terminal.app, for example — the key arrives as a
plain Enter, so set `shortcut` to something else (or use `/dictate`).

`alt+m` is the second default, for terminals where `ctrl+shift+m` does not work. It needs Option to act as
Alt/Meta, otherwise macOS types `µ`:

- VS Code: `ctrl+shift+m` is VS Code's own Problems-panel shortcut, so use `alt+m` and set
  `"terminal.integrated.macOptionIsMeta": true` in the VS Code user settings.
- Ghostty: `ctrl+shift+m` works as is; for `alt+m` set `macos-option-as-alt = left`.
- Terminal.app: Settings > Profiles > Keyboard > "Use Option as Meta key".

The retry shortcut (`ctrl+shift+r`) needs the same terminal support.

## How it works

Audio is captured from ffmpeg as 16 kHz mono s16le PCM. Recognisers that only transcribe whole recordings get
pieces: audio is cut at the first pause after `pieceMinSec` (or, with no pause, at the quietest moment of the
last 15 s once `pieceMaxSec` is reached), each piece is sent as soon as it ends, pieces are transcribed
concurrently and their text is delivered in order. Keep `pieceMaxSec` at 90 or below for servers with audio
length limits. A piece that fails is retried once; if it fails again the fallback takes over when one is enabled
(see below), and otherwise that piece becomes a gap: the pieces that did succeed are still inserted, with a
marker where the gap is, and only the failed spans are kept.

## Failure behaviour and kept recordings

The audio is written to a WAV under `~/.pi/agent/pi-dictate/recordings/` (mode 0600) *before* the network is
waited on. Successfully transcribed files are deleted at once; older ones are pruned after 7 days. A recording
that contains only silence is not sent — the mic is probably blocked or muted, and the notification says so.

When nothing at all was transcribed, the editor is left untouched, the whole recording is kept as it is, and
the error names the file; run `/dictate retry` to send it again.

When only some pieces fail, what did succeed is still inserted, and each failed piece is left as the marker
`[…untranscribed m:ss-m:ss…]` in the text. Only the failed audio is kept, as a WAV named
`<stamp>_<startMs>-<endMs>.wav` (the recording's own file is deleted), so `/dictate retry` and the retry
shortcut (`ctrl+shift+r`) send just those spans. A retried span replaces its marker when the marker is still in
the editor; otherwise its text is inserted at the cursor and a notification says where in the dictation it
belongs (`m:ss-m:ss`). A submitted `/dictate retry` runs with an empty editor, so the retry shortcut is the way
to fill a marker in place.

## Apple-only mode

Leave `baseUrl` and `model` empty and keep `"fallback": "apple"` — the default on macOS — and dictation never
touches the network: every piece goes straight to Apple's on-device recogniser. Nothing else is needed in the
config file, and `/dictate status` shows `engine=apple-only`. It needs macOS 26 and `swiftc` as described below;
where it cannot run, starting a recording says why and does nothing. Setting only one of `baseUrl`/`model` is
still a configuration problem, as is having both empty with `"fallback": "none"` — the error names
`"fallback": "apple"` as the no-server option.

## On-device fallback (macOS 26+)

The fallback is `apple` on macOS and `none` elsewhere by default; set `"fallback": "none"` (or
`PI_DICTATE_FALLBACK=none`) to turn it off. With no `baseUrl`/`model` configured it is the only engine (see
`Apple-only mode`).

- It needs macOS 26 and the Xcode command line tools (`xcode-select --install`). The Swift helper
  `src/apple-stt.swift` is compiled with `xcrun swiftc` on first use into `<state dir>/bin`
  (`~/.pi/agent/pi-dictate/bin`) and cached there by a hash of its source.
- Apple downloads the speech model once, in the background, when the fallback or `npm run check:apple` first
  runs.
- The order is: the remote endpoint, one retry of that piece, then on-device for that piece and every later one.
  Before the first piece a 3 s probe of `<baseUrl>/models` runs; when the endpoint is down the whole dictation
  goes on-device straight away, and a notification says why.
- The locale comes from `language`: `en` becomes `en-US`, empty uses the system locale, anything else is passed
  as it is.
- `vocabulary` is passed to the recogniser as contextual strings.
- The on-device text can differ in quality from the remote model; replacements are applied to it as usual.
- Where it cannot run (not macOS, not macOS 26, no Swift compiler) the extension says so once and uses the
  endpoint alone; `/dictate status` shows the reason.

## Privacy

Audio goes only to the configured `baseUrl` (nowhere at all in Apple-only mode). The API key is read from the env var named by `apiKeyEnv` and is
never logged, shown or written anywhere. Text is only ever put into the editor; `pi.sendUserMessage` and
`pi.sendMessage` are never called. With the fallback on, failed pieces are recognised on the Mac by a helper
that reads audio files and never the microphone.

## Development

```sh
npm test                                            # unit tests (piecewise cutting, STT client, config, fillers, replacements, insert)
npm run smoke                                       # end-to-end, microphone-free, stub endpoint
npm run smoke -- --live                             # end-to-end against the configured endpoint
npm run check:ext                                   # the pi extension through a fake pi and a stub STT server
npm run check:apple                                 # on-device recogniser alone and as a fallback (skips if unsupported)
node --experimental-strip-types scripts/ext-check.ts
```

The smoke scripts generate a spoken sample with macOS `say`; set `PI_DICTATE_SAMPLE` to a 16 kHz mono WAV to
use your own.

## Credits

Parts of `src/piecewise.ts`, `src/stt.ts`, `src/mic.ts`, `src/apple.ts` and `src/apple-stt.swift` are adapted from
[pi-speech](https://github.com/jkeskikangas/pi-mobile/tree/main/packages/pi-speech) by Jarno Keskikangas (MIT).
See `THIRD_PARTY_NOTICES.md`.

## Status

Runs on ZY's Mac; reinstall after the Mac-main cutover.
