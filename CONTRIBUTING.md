# Develop and test Coach Jack

Run commands from the repository root with Node.js 24. Use fictional accounts and disposable records. Follow the [data-handling rules](AGENTS.md) for captures.

## Verify locally

```sh
npm ci
npm run verify
```

Verification covers documentation links, formatting, linting, tests, type checks, and the production build. Run `npm run verify:docs` to check repository paths, heading links, and source line links after editing documentation. Apply formatting with `npm run format`. On pull requests, the [Tests workflow](.github/workflows/tests.yml) runs verification and a browser smoke check.

## Run the app locally

1. In a fresh checkout, run `npm ci`, start `npx convex dev`, and choose anonymous local development.
2. In another terminal, use `npx convex env set` with fictional values for `AUTH_GOOGLE_CLIENT_ID` and `AUTH_GOOGLE_CLIENT_SECRET` on the local deployment. Wait for the Convex watcher to finish.
3. Run `npm run dev` and open Vite’s URL. Look for **Continue with Google** on the sign-in page.
4. At the local HTTP Actions URL, typically `http://127.0.0.1:3211`, open `/oauth/google/callback` without parameters. Expect a callback error. Use the browser smoke check to test signed-in flows.

## Check the browser and coaching tools

On Linux or macOS, install Chromium and run the smoke check.

```sh
npx playwright install --with-deps chromium
npm run acceptance:local
```

The smoke check tests account access, consent renewal, reviewed activity saves, and progress comparisons. It uses a fresh loopback backend, fictional sign-in, and a scripted gateway. The first run may download the Convex binary.

Run `npm run verify:acceptance` when you change the staged acceptance app, fixture functions, or build. List the hosted browser cases offline with `npm run e2e:pilot -- --list`. To run the cases, follow the [hosted test runbook](docs/operations/run-hosted-tests-and-verify-releases.md).

## Review a coaching change

Prepare and compare a draft with the [coaching walkthrough](docs/edit-coaching-guidance.md). Get engineering review for changes to tool use or approvals in [App behavior](prompts/coach-system.md#app-behavior).

Run `npm test -- scripts/prompt-evals.test.mts` after changing case assignments or the [evaluation catalog](scripts/prompt-case-coverage.mts). Follow the [prompt publishing procedure](docs/operations/publish-and-roll-back-coaching-prompts.md) for releases.
