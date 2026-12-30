# TalkType

**Offline, live speech-to-text dictation for Chrome** supporting **Persian (`fa`)**, **English (`en`)**, and **Arabic (`ar`)**. Once a language model is downloaded, all audio processing happens locally on your device via WebAssembly (`TinyASR`).

> [راهنمای کامل فارسی (README-fa.md)](README-fa.md)

---

## Features

- **100% offline recognition** after initial model download — audio never leaves your browser.
- **Live streaming previews** directly inside `<input>`, `<textarea>`, and `contenteditable` editors (React, Lexical, Tiptap, iframes).
- **Two recording modes**:
  - **Hold-to-talk (Short):** Hold the shortcut key or floating mic button, speak, and release.
  - **Continuous (Latched):** Click the floating mic button (or double-tap the default modifier key) to keep recording until clicked/pressed again. Press `Esc` to cancel.
- **Studio multi-theme UI (5 handcrafted palettes, synced across popup & web pages):**
  - `Aurora` (شفق — luminous light default), `Sand` (سند — warm editorial light), `Sage` (یشمی — calm botanical light), `Obsidian` (ابسیدین — graphite dark), and `Plum` (مخملی — velvet twilight dark).
- **Control where the floating button appears:**
  - Toggle **نمایش دکمه کنار فیلدها** (`showFieldIcon`) off to hide the button inside text fields while keeping keyboard shortcuts active (a tiny stop button pins cleanly to the corner only while recording).
  - Toggle **غیرفعال در این سایت** (`disabledHosts`) to completely disable TalkType (UI and shortcuts) on any specific site.
  - Multiline editors (`textarea` / `contenteditable`) align the button neatly at the bottom corner instead of over the middle line of text; narrow inputs (`< 72px`) skip the inline icon automatically.
- **GitHub-based source, license & manual update check:**
  - Upstream source and releases are tracked directly at [`HassanHelfi/TalkType`](https://github.com/HassanHelfi/TalkType).
  - Click **بررسی آپدیت** in the popup to check GitHub Releases on demand (no automatic background network calls; falls back to `manifest.json` if no formal release exists).
- **100% offline dictation:** Bundled local `Vazirmatn` variable font (`assets/fonts/Vazirmatn-Variable.ttf`), crisp vector icons, and local WebAssembly engine — internet is only used when you explicitly download a model or click **بررسی آپدیت**.
- **Google Workspace (Docs, Sheets, Slides & Drawings) support:** Live preview shows in a themed bottom panel; after stopping, final text is pasted directly at the cursor/cell (without replacing your system clipboard). If direct paste is unavailable, the copy panel opens automatically.
- **Actionable error handling:** Clear, localized error banners and toasts for microphone permissions, missing/busy microphone devices, network/timeout/quota/integrity download failures, and field changes.
- **Custom physical shortcut picker:** Bind any Latin letter (`A–Z`) with built-in protection against reserved, combination, and non-ASCII keys.
- **Optional auto-advance:** Move focus to the next editable field after dictation completes.

---

## Quick Start

1. Download or clone this repository.
2. Open `chrome://extensions` in Chrome **119+** and enable **Developer mode**.
3. Click **Load unpacked** and select the folder containing `manifest.json`.
4. Click the **TalkType** toolbar icon:
   - Open **مدل‌های زبان** (Language models) and download Persian, English, or Arabic.
   - Toggle **فعال‌کردن دیکته** (Enable dictation) on and approve the requested site & microphone permissions.
   - Pick your favorite color theme from the top swatch bar.

---

## Keyboard Shortcuts

| Platform | Default Key | Behavior |
|---|---|---|
| macOS | Right `Option` (`AltRight`) | Hold for short dictation · Double-tap for continuous |
| Windows / Linux | Right `Control` (`ControlRight`) | Hold for short dictation · Double-tap for continuous |
| Any | `Esc` | Cancel the current dictation |

---

## Local Sandbox & Tests

Start the included test page locally:

```bash
python3 -m http.server 8766 --bind 127.0.0.1
```

Then open `http://127.0.0.1:8766/test-page.html` in Chrome.

Run the automated unit test suite (Node.js 22+, zero external dependencies):

```bash
node --test tests/*.test.mjs
```

---

## Architecture

| File | Responsibility |
|---|---|
| `manifest.json` | MV3 extension config, CSP, permissions |
| `background.js` | Service worker, control/update queues, tab lifecycle, workspace origin validation |
| `audio.js` | Offscreen document managing mic capture, `AudioWorklet`, recognizer worker, and model jobs |
| `pcm-worklet.js` | 16 kHz mono PCM streaming worklet |
| `recognizer.js` | Module Web Worker wrapping `assets/tinyasr.wasm` |
| `models.js` / `model-files.js` | Cache API storage, SHA-256 verification, gzip decompression, typed error reporting |
| `field.js` | Content script handling editable fields, Shadow DOM floating UI, themes, and copy panel |
| `popup.html` / `popup.css` / `popup.js` | Extension popup UI, 5 themes, status banners, key picker, model manager |
| `key-rules.js` | Shortcut validation and platform defaults |
| `deadline.js` | Promise timeout helper |
| `updates.js` | Upstream GitHub repository/license metadata, manual update checker, version compare & host normalization |
| `tests/` | Unit tests using `node:test` |

---

## Source, Licensing & Updates

- **TalkType repository & releases:** [HassanHelfi/TalkType](https://github.com/HassanHelfi/TalkType) · [Releases](https://github.com/HassanHelfi/TalkType/releases)
- **Speech engine:** `assets/tinyasr.wasm` from [dkaraush/tinyasr](https://github.com/dkaraush/tinyasr/tree/8bdecc4d2bdd3eb53f3c7961372f8b102ea86dd0) · [build script](https://github.com/dkaraush/tinyasr/blob/8bdecc4d2bdd3eb53f3c7961372f8b102ea86dd0/web/build.sh)
- **Models:** downloaded once on demand from [TinyASR models](https://github.com/dkaraush/tinyasr/tree/8bdecc4d2bdd3eb53f3c7961372f8b102ea86dd0/models) with SHA-256 verification.
- **TinyASR license:** [GPLv3](https://github.com/dkaraush/tinyasr/blob/main/LICENSE) · [Store distribution exception](https://github.com/dkaraush/tinyasr/blob/main/LICENSE-EXCEPTION.md)
- **Note:** Upstream `HassanHelfi/TalkType` currently defines licensing directly in its GitHub repository; update checks always point to `https://github.com/HassanHelfi/TalkType/releases`.
