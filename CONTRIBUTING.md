# Test a change

Use Node.js 24. Run commands from the repository root with fictional accounts and disposable records. Keep coaching data, credentials, session files and captured requests and replies out of Git and review artifacts.

## Verify locally

```sh
npm ci
npm run verify
npm run e2e:pilot -- --list
```

Verification checks formatting and linting, runs the web and Convex tests, type-checks the app and builds the frontend. Playwright lists the hosted browser cases without connecting to a deployment. [Tests](.github/workflows/tests.yml) runs verification and a separate Chromium smoke check on pull requests. [Release](.github/workflows/release.yml) reuses both checks for app or prompt changes on `main` and manual runs.

Run `npm run format` to format supported files, `npm run format:check` to check formatting, and `npm run lint` to run Biome’s recommended rules. Biome skips generated files, lockfiles and installed agent skills. It preserves the exact bytes of the coaching prompt. HTML formatting uses Biome’s experimental support.

## Run the app locally

1. In a fresh checkout, start `npx convex dev`. Choose anonymous local development if prompted. This route check needs no cloud account or access token.
2. In a second terminal, set `AUTH_GOOGLE_CLIENT_ID` and `AUTH_GOOGLE_CLIENT_SECRET` on that local deployment to fictional placeholders with `npx convex env set`. Let the watcher push again.
3. Run `npm run dev` and open Vite’s URL. The sign-in page should offer **Continue with Google**.
4. Open `/oauth/google/callback` with no parameters on the local HTTP Actions URL, typically `http://127.0.0.1:3211`. Expect the callback error. Use the browser smoke check below to exercise signed-in behavior with fictional accounts.

## Check the browser and coaching tools

On Linux or macOS, install Chromium and run the smoke check.

```sh
npx playwright install --with-deps chromium
npm run acceptance:local
```

The first run may download the Convex binary. A fresh loopback backend uses a scripted gateway and a fixture prompt. Chromium exercises the app’s SDK, account isolation, invitations, draft editing and confirmation, consent across two sessions and a twelve-week comparison before and after saving. The consent fixture changes the model on one account’s earlier agreement. The second tab renews it through the UI. The [hosted consent check](docs/operations/hosted-acceptance.md#verify-consent-across-sessions) switches the actual model on a disposable deployment.

| To check                                                                              | Run                                                                                                                              |
| ------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| Draft, consent and progress with scripted replies                                     | `npm test -- scripts/scripted-coach.test.mts`                                                                                    |
| One save followed by a failed summary and a read-only retry                           | `npm test -- convex/coach.test.ts -t "a failed summary read retries with the saved untimed activity"`                            |
| A due check-in during quick logging, a barrier conversation and explicit postponement | `npm test -- convex/coach.test.ts -t "a due weekly check-in stays out of quick log and barrier turns and moves only on request"` |
| Staged hosted instrumentation, private SDK fixtures and build                         | `npm run verify:acceptance`                                                                                                      |

The staged check and local smoke check can run together. Each uses its own anonymous deployment and loopback ports.

## Review a coaching change

Start with the [coaching walkthrough](docs/coaching.md#reviewing-how-jack-coaches). Coaching experts edit [Coaching guidance](prompts/coach-system.md#coaching-guidance). Changes to tool use and approvals in [App behavior](prompts/coach-system.md#app-behavior) go through engineering review. [ADR 0006](docs/adr/0006-expert-editable-coaching.md) explains the division.

Use the [fictional scenarios and rubric](docs/evals.md) for review. The [case catalog](scripts/prompt-case-coverage.mts) defines the required cases, branches and turn counts. Run `npm test -- scripts/prompt-evals.test.mts` to check the executable assignments against it.

Before release, follow [hosted acceptance](docs/operations/hosted-acceptance.md) and the [prompt publishing procedure](docs/operations/prompt-publishing.md). A new live deployment needs an approved active revision before serving Coach.
