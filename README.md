# Relaunch

A desktop app for Windows, macOS and Linux. Give it a business's website and pick a Claude model. It captures the site,
reviews it, writes a mock-up plan, builds a better website, publishes a preview you can pitch, and then works out the DNS
changes to put it on the real domain.

## Run it from source
Node.js 22 or newer.

    npm install
    npm run dev

## Connect Claude
Either way works, chosen in the app:
- An Anthropic API key, billed per use. The app shows the running cost of each project.
- Claude Code, if it is installed and signed in on the same computer.

## Publish
- **Vercel** or **Netlify**: paste an access token. The preview stays online and can later move to the real domain.
  Vercel's free Hobby plan is for non-commercial use only, so client work needs Pro.
- **Temporary link**: no account, but needs Node.js. Lasts about an hour.

Previews are hidden from search engines and carry a "concept" ribbon until you go live.

## Where things are kept
Projects are plain folders in `Documents/Relaunch Projects`. Keys are encrypted with the operating system's keychain.

## Develop
    npm run typecheck
    npm test              # unit and module tests
    npm run test:e2e      # the real app, start to finish, with pretend outside services
    npm run dist          # installers for the current system, in dist/

`.github/workflows/build.yml` builds installers for all three systems. They are not signed with a paid certificate, so
Windows and macOS warn the first time the app is opened.
