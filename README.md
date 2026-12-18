![Read Aloud Turbo](docs/hero.png)

# Read Aloud Turbo for Claude

A small browser extension that plays Claude's read-aloud faster, up to 3×, with the same voice and the same pitch.

> **Unofficial.** This project is not affiliated with, endorsed by, or supported by Anthropic. "Claude" is a trademark of Anthropic.

## Why

Read-aloud on claude.ai offers only a few speed steps, and the fastest one is too slow for people who are used to listening at 2× or more. This extension adds the missing speeds.

![Same text, half the listening time](docs/speed.png)

## Install

There is no store listing yet, so you load the folder yourself. It takes about a minute.

1. Download this repository (**Code → Download ZIP**) and unpack it.
2. Open `chrome://extensions` in Chrome, or `edge://extensions` in Edge.
3. Turn on **Developer mode**.
4. Click **Load unpacked** and choose the `extension` folder.
5. Reload any open claude.ai tab.

## Use

A small badge appears in the bottom right corner of claude.ai.

| Action | Result |
|---|---|
| Click the badge | Next faster speed |
| Right-click the badge | Next slower speed |

Speeds: 1×, 1.25×, 1.5×, 1.75×, 2×, 2.5×, 3×. Your choice is remembered. You can change it while something is being read; the new speed is heard after about two seconds. At 1× the extension does nothing and the audio passes through untouched.

## How it works

![How it works](docs/how-it-works.png)

The speech reaches the page as Opus packets over a WebSocket, and it arrives faster than real time. The extension decodes those packets with WebCodecs, shortens the audio with WSOLA (a time-stretching method that keeps the pitch), encodes it back to Opus and hands it to the page. The page then plays it exactly as it would play the original.

## Privacy

- Everything runs inside your browser tab.
- The extension makes no network requests of its own and sends nothing anywhere.
- It only runs on `https://claude.ai/*` and asks for no other permissions.
- The whole thing is one readable file: [`extension/turbo.js`](extension/turbo.js).

## Limits

- **It can break.** The extension relies on how claude.ai delivers read-aloud audio today. That is an internal detail which can change without notice. If it stops working, set the badge to 1× or remove the extension, and please open an issue.
- **Chromium only.** It needs WebCodecs and the `MAIN` world for content scripts. It was tested in Chrome. Firefox and Safari are untested.
- **Tested lightly.** The 66 s → 33 s figure comes from a single read-aloud at 2×. Very high speeds can sound rough on some voices.
- **The desktop app** does not load browser extensions. Advanced users can paste the contents of `turbo.js` into the developer console there; it lasts until the app restarts.

## License

MIT, see [LICENSE](LICENSE).
