# Test a change

Use Node.js 24 and run these checks from the repository root.

```sh
npm ci
npm run verify
npm run e2e:pilot -- --list
```

Verification checks Biome formatting and linting, runs the web and Convex tests, type-checks the app and builds the frontend. The checks use fictional records and mocked services. [GitHub Actions](.github/workflows/tests.yml) runs `npm run verify` on Linux for every pull request and push to `main`.

Edit the [coaching approach](docs/coaching.md) and [progress definitions](docs/progress.md) independently. The [glossary](GLOSSARY.md) defines the coaching terms used across the repo. Coaching experts own what Coach asks, listens for and says in [Coaching guidance](prompts/coach-system.md#coaching-guidance). For example, they can change an intake question to ask what being more active would let the person do. Changes to which records Coach opens, saves or proposes, and when approval is needed, go through engineering review in [App behavior](prompts/coach-system.md#app-behavior). Follow the [publishing procedure](docs/coach-jack-pilot.md) for production prompt changes. Stage and activate an approved revision before serving Coach on a new live deployment.

Playwright listing verifies discovery without hosted settings. The [pilot runbook](docs/coach-jack-pilot.md) covers the local browser setup, hosted smoke, model privacy, coaching review and email delivery checks required before release.

Run `npm run format` to format supported files, `npm run format:check` to check formatting, and `npm run lint` to run Biome’s recommended rules. Biome skips generated files, lockfiles and installed agent skills. Biome preserves the exact bytes of the authored coaching prompt template. HTML formatting uses Biome’s experimental support.
