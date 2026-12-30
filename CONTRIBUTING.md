# Test a change

Use Node.js 24 and run these checks from the repository root.

```sh
npm ci
npm run verify
npm run e2e:pilot -- --list
```

Verification checks Biome formatting and linting, runs the web and Convex tests, type-checks the app and builds the frontend. The checks use fictional records and mocked services. GitHub Actions runs the same checks on Linux through [Tests](.github/workflows/tests.yml) for pull requests and through [Release](.github/workflows/release.yml) for pushes to `main`.

The [system prompt](prompts/coach-system.md) is the source for Coach's instructions and examples. Link to its relevant section from other docs. Coaching experts edit what Coach asks, listens for and says in [Coaching guidance](prompts/coach-system.md#coaching-guidance). Changes to tool use and approvals go through engineering review in [App behavior](prompts/coach-system.md#app-behavior). The [coaching overview](docs/coaching.md) links to the research, and the [glossary](GLOSSARY.md) defines the terms used across the repo.

Follow the [publishing procedure](docs/coach-jack-pilot.md#publish-and-roll-back-the-coaching-prompt) for production prompt changes. Stage and activate an approved revision before serving Coach on a new live deployment.

Playwright listing verifies discovery without hosted settings. Run `npm test -- scripts/scripted-coach.test.mts` for a quick draft, consent and progress check with scripted replies. Run `npm run acceptance:local` for the corresponding Chromium flows against a fresh local backend. The [pilot runbook](docs/coach-jack-pilot.md) covers browser setup, hosted smoke, model privacy, coaching review and email delivery checks required before release.

Run `npm run format` to format supported files, `npm run format:check` to check formatting, and `npm run lint` to run Biome’s recommended rules. Biome skips generated files, lockfiles and installed agent skills. Biome preserves the exact bytes of the authored coaching prompt template. HTML formatting uses Biome’s experimental support.
