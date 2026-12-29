# Curbpeal

A desktop app for Windows, macOS and Linux. Give it a business's website and pick a Claude or ChatGPT model. It captures the site,
reviews it, writes a mock-up plan, builds a better website, publishes a preview you can pitch, and then works out the DNS
changes to put it on the real domain.

## Run it from source
Node.js 22 or newer.

    npm install
    npm run dev

## Connect Claude or ChatGPT
Pick any of these in the app, for all projects or one at a time:
- **Claude sign-in**: uses your Claude plan through [Claude Code](https://code.claude.com/docs/en/setup), Anthropic's own
  program. The app starts its sign-in, which opens your browser.
- **ChatGPT sign-in**: uses your ChatGPT plan through [Codex](https://learn.chatgpt.com/docs/codex/cli), OpenAI's own program.
- **Claude API** or **ChatGPT API**: a key from Anthropic or OpenAI, billed per use. The app shows each project's running cost.

The sign-ins belong to those programs: Curbpeal never sees or stores your password or session. Anthropic allows people to
sign in to Claude Code with their own plan, but does not allow third-party developers to offer Claude.ai login in their own
apps; see its [rules](https://code.claude.com/docs/en/legal-and-compliance). If you distribute Curbpeal to other people as a
product, have them use API keys.

## Publish
- **Vercel** or **Netlify**: paste an access token. The preview stays online and can later move to the real domain.
  Vercel's free Hobby plan is for non-commercial use only, so client work needs Pro.
- **Temporary link**: no account, but needs Node.js. Lasts about an hour.

Previews are hidden from search engines and carry a "concept" ribbon until you go live.

## Where things are kept
Projects are plain folders in `Documents/Curbpeal Projects`. Keys are stored only on your computer, encrypted with the
operating system's keychain.

## Develop
    npm run typecheck
    npm test              # unit and module tests
    npm run test:e2e      # the real app, start to finish, with pretend outside services
    npm run dist          # installers for the current system, in dist/

`.github/workflows/build.yml` builds installers for all three systems. They are not signed with a paid certificate, so
Windows and macOS warn the first time the app is opened.
