# Test a change

Use Node.js 24 and run these checks from the repository root.

```sh
npm ci
npm run verify
npm run e2e:pilot -- --list
```

Verification checks Biome formatting and linting, runs the web and Convex tests, checks generated coaching guidance, type-checks the app and builds the frontend. The checks use fictional records and mocked services. [GitHub Actions](.github/workflows/tests.yml) runs `npm run verify` on Linux for every pull request and push to `main`.

If you change the [coaching approach](docs/coaching.md) or [progress definitions](docs/progress.md), run `npm run guidance` and commit any change to `convex/coachGuidance.ts` with its source. The generator includes selected sections in the production prompt.

Playwright listing verifies discovery without hosted settings. The [pilot runbook](docs/coach-jack-pilot.md) covers the local browser setup, hosted smoke, model privacy, coaching review and email delivery checks required before release.

Run `npm run format` to format supported files, `npm run format:check` to check formatting, and `npm run lint` to run Biome’s recommended rules. Biome skips generated files, lockfiles and installed agent skills. The coaching and progress documents are linted but excluded from formatting because their exact Markdown is used in the generated coaching prompt. HTML formatting uses Biome’s experimental support.
