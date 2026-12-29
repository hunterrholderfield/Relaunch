# Relaunch

A desktop app for Windows, macOS and Linux. Give it a business's website and pick a Claude or ChatGPT model. It captures the site,
reviews it, writes a mock-up plan, builds a better website, publishes a preview you can pitch, and then works out the DNS
changes to put it on the real domain.

## Run it from source
Node.js 22 or newer.

    npm install
    npm run dev

## Connect Claude or ChatGPT
Pick any of these in the app, for all projects or one at a time:
- **ChatGPT plan**: choose Continue with ChatGPT and sign in on OpenAI's page. No API key and nothing to install. It uses
  [OpenAI's sign-in for open-source apps](https://developers.openai.com/siwc/token-sharing-open-source), and work counts toward your plan.
- **Claude API** or **ChatGPT API**: a key from Anthropic or OpenAI, billed per use. The app shows each project's running cost.

Relaunch never sees your ChatGPT password. The sign-in is stored only on your computer, encrypted like the keys.

Relaunch does not offer a Claude login, because Anthropic does not allow other apps to
([its rules](https://code.claude.com/docs/en/legal-and-compliance)). To use Claude, add an API key. If Claude Code is already
installed and signed in on your computer, Relaunch can run it for your own projects; check Anthropic's rules for whether that
suits your use.

## Publish
- **Vercel** or **Netlify**: paste an access token. The preview stays online and can later move to the real domain.
  Vercel's free Hobby plan is for non-commercial use only, so client work needs Pro.
- **Temporary link**: no account, but needs Node.js. Lasts about an hour.

Previews are hidden from search engines and carry a "concept" ribbon until you go live.

## Where things are kept
Projects are plain folders in `Documents/Relaunch Projects` (or `Documents/Curbpeal Projects` if you used
the app under its earlier name, Curbpeal). Keys are stored only on your computer, encrypted with the
operating system's keychain.

## Develop
    npm run typecheck
    npm test              # unit and module tests
    npm run test:e2e      # the real app, start to finish, with pretend outside services
    npm run dist          # installers for the current system, in dist/

`.github/workflows/build.yml` builds installers for all three systems. They are not signed with a paid certificate, so
Windows and macOS warn the first time the app is opened.

## Licence
[MIT](LICENSE). Created and maintained by [ANOMALIZING LLC](https://anomaliz.ing).
