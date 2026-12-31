# Develop and test Coach Jack

Run commands from the repository root with the Node.js version pinned in the [Tests workflow](.github/workflows/tests.yml). Follow the [data-handling rules](AGENTS.md#data-handling) for fixtures and captures.

## Verify locally

```sh
npm ci
npm run verify
```

For Markdown changes, run `npm run verify:docs` to check repository paths, heading links, and source line links. Apply formatting with `npm run format`. Pull requests also run the browser smoke check.

## Run the app locally

1. Run `npm ci` in a fresh checkout. Start `npx convex dev` and choose anonymous local development. Keep the watcher running after the functions are ready.
2. In another terminal, use `npx convex env set` to set fictional values for `AUTH_GOOGLE_CLIENT_ID` and `AUTH_GOOGLE_CLIENT_SECRET` on the local deployment.
3. Run `npm run dev` and open Vite’s URL. Verify that the sign-in page shows **Continue with Google**.
4. Open `/oauth/google/callback` at the local HTTP Actions URL, typically `http://127.0.0.1:3211`. Expect a callback error with no parameters. Use the [browser smoke check](#check-the-browser-and-coaching-tools) for signed-in flows.

## Check the browser and coaching tools

On Linux or macOS, install Chromium and run the smoke check.

```sh
npx playwright install --with-deps chromium
npm run acceptance:local
```

The smoke check uses a fresh loopback backend, fictional sign-in, and a scripted gateway. The first run may download the Convex binary.

Run `npm run verify:acceptance` after changing the staged acceptance app, fixture functions, or build. List cases offline with `npm run e2e:pilot -- --list`. For cloud runs, follow [hosted acceptance](docs/operations/run-hosted-tests-and-verify-releases.md#test-the-app-on-a-disposable-deployment).

## Review a coaching change

Prepare and compare a draft with the [coaching walkthrough](docs/edit-coaching-guidance.md). Get engineering review for changes to tool use or approvals in [App behavior](prompts/coach-system.md#app-behavior).

Run `npm test -- scripts/prompt-evals.test.mts` after changing case assignments or the [evaluation catalog](scripts/prompt-case-coverage.mts). Follow the [prompt publishing procedure](docs/operations/publish-and-roll-back-coaching-prompts.md) for releases.
