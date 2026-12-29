<div align="center">

<img src="build/icon.png" width="96" alt="Relaunch icon">

# Relaunch

**Give it a business's old website. Get back a better one, online and ready to pitch.**

[![Latest release](https://img.shields.io/github/v/release/hunterrholderfield/Relaunch?label=release&color=00607f)](https://github.com/hunterrholderfield/Relaunch/releases/latest)
[![Downloads](https://img.shields.io/github/downloads/hunterrholderfield/Relaunch/total?color=00607f)](https://github.com/hunterrholderfield/Relaunch/releases)
[![Installers](https://img.shields.io/github/actions/workflow/status/hunterrholderfield/Relaunch/build.yml?branch=main&label=installers)](https://github.com/hunterrholderfield/Relaunch/actions/workflows/build.yml)
[![License: MIT](https://img.shields.io/github/license/hunterrholderfield/Relaunch?color=00607f)](LICENSE)
![Platforms](https://img.shields.io/badge/platform-Windows%20%7C%20macOS%20%7C%20Linux-00607f)
![Built with Electron](https://img.shields.io/badge/built%20with-Electron-00607f)

`website-redesign` &nbsp; `claude` &nbsp; `chatgpt` &nbsp; `static-sites` &nbsp; `dns` &nbsp; `electron` &nbsp; `keys-stay-local`

[See it work](#see-it-work) · [Get the app](#get-the-app) · [Connect Claude or ChatGPT](#connect-claude-or-chatgpt) · [Publishing](#publishing) · [Privacy](#privacy) · [Run from source](#run-from-source)

<img src="docs/demo.gif" width="800" alt="Relaunch taking a veterinary clinic's dated website through capture, review, plan, build, publish and go live">

</div>

Relaunch is a desktop app. You type in a website address and pick a Claude or ChatGPT model. The app captures the site, reviews it, writes a full mock-up plan, builds the replacement, publishes a preview link you can send to the owner, and then works out the DNS changes that put it on the real domain. Each business is its own project, so you can stop and come back.

| Step | What you get |
| --- | --- |
| Capture | Screenshots, words, pictures and contact details from the current site, with how fast and how heavy it is |
| Review | Scores for design, content, phones, speed, search and more, and a list of what to fix |
| Plan | Colors, type, pages and sections, all editable before anything is built |
| Build | A complete static website, checked on desktop and phone. Ask for changes in plain words |
| Publish | A private preview link and a before-and-after proposal page for the owner |
| Go live | The exact DNS records to change, which ones to leave alone, and a check that they worked |

## See it work

The pictures show the real app with an invented business.

### Review: what is holding the current site back

<img src="docs/review.png" width="800" alt="The review of a veterinary clinic's website, with scores out of 100 for design, content, phones, speed, search, accessibility, enquiries and trust">

### Plan: agree on the direction first

<img src="docs/plan.png" width="800" alt="The plan, with a headline, a strategy, a color palette and the chosen typefaces">

### Build: the new site, next to the old one

Switch between before and after, check it at phone size, and ask for changes in the chat. Every change is kept as a version you can go back to.

<img src="docs/build.png" width="800" alt="The new website in the preview, with a chat beside it where the phone number was made bigger">

### Go live: the DNS records, spelled out

<img src="docs/go-live.png" width="800" alt="A table of DNS records to change, delete and add, with a warning not to touch the email record">

<details>
<summary>More pictures: capture and publish</summary>

<img src="docs/capture.png" width="800" alt="The captured website, with its pages, load time and desktop and phone screenshots">

<img src="docs/publish.png" width="800" alt="The published preview, with links to the preview and the proposal page">

</details>

## Get the app

Get the file for your computer from the [Releases page](https://github.com/hunterrholderfield/Relaunch/releases/latest).

| System | File |
| --- | --- |
| Windows, 64-bit | `…-win-x64.exe` |
| Mac with Apple silicon (M1 or later) | `…-mac-arm64.dmg` or `.zip` |
| Mac with an Intel processor | `…-mac-x64.dmg` or `.zip` |
| Linux, 64-bit | `…-linux-x86_64.AppImage` |

The apps are not signed with a paid developer certificate, so Windows and macOS warn you the first time. If you would rather not bypass the warning, [run it from source](#run-from-source). `SHA256SUMS.txt` lists the checksum of each file.

- **Windows:** if "Windows protected your PC" appears, choose **More info**, then **Run anyway**.
- **macOS:** after the first warning, open **System Settings > Privacy & Security** and choose **Open Anyway**.
- **Linux:** make the file executable with `chmod +x`, then run it.

Until version 0.3.0 the app was called Curbpeal. If you used it under that name, your settings and projects carry over.

## Connect Claude or ChatGPT

Pick any of these, for all projects or one at a time:

| Way | What you need | What it costs |
| --- | --- | --- |
| **ChatGPT plan** | Choose **Continue with ChatGPT** and sign in on OpenAI's page. No API key | Counts toward your plan's usage |
| **Claude API** | A key from [Anthropic](https://platform.claude.com/settings/keys) | Billed per use |
| **ChatGPT API** | A key from [OpenAI](https://platform.openai.com/api-keys) | Billed per use |

With a key, the app shows each project's running cost. The ChatGPT plan option uses [OpenAI's sign-in for open-source apps](https://developers.openai.com/siwc/token-sharing-open-source).

Relaunch does not offer a Claude login, because Anthropic [does not allow other apps to](https://code.claude.com/docs/en/legal-and-compliance). If Claude Code is already installed and signed in on your computer, Relaunch can run it for your own projects; check Anthropic's rules for whether that suits your use.

## Publishing

| Where | What you need | How long it stays |
| --- | --- | --- |
| **Vercel** | An access token. The free Hobby plan is for non-commercial use only, so client work needs Pro | Until you remove it. Can move to the real domain |
| **Netlify** | An access token | Until you remove it. Can move to the real domain |
| **Temporary link** | [Node.js](https://nodejs.org). No account | About an hour |

Previews are hidden from search engines and carry a "concept" ribbon until you go live. You can also save the website as a zip file and host it anywhere.

## Privacy

- API keys, access tokens and the ChatGPT sign-in stay on your computer, encrypted with the operating system's keychain. Without a keychain they are kept only until you close the app.
- Relaunch never sees your ChatGPT password.
- Projects are plain folders in `Documents/Relaunch Projects`.
- What the app captures from a website is sent to the AI service you chose, so it can do the work. A site is published only when you say so.

## Run from source

You need [Node.js](https://nodejs.org) 22 or later. In a copy of this repository:

```sh
npm install
npm run dev
```

| Command | What it does |
| --- | --- |
| `npm run typecheck` | Checks the types |
| `npm test` | Runs the unit and module tests |
| `npm run test:e2e` | Runs the real app from start to finish, with pretend outside services |
| `npm run screenshots` | Takes the pictures on this page again |
| `npm run dist` | Builds the installers for your system, in `dist/` |

## License

[MIT](LICENSE). Created and maintained by [ANOMALIZING LLC](https://anomaliz.ing).
