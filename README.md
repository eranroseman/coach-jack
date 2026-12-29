# Coach Jack

Coach Jack is an invite-only web app for physical activity coaching. Talk with Coach Jack, log completed activities, review your weekly plan, and opt in to email reminders that arrive with the browser closed. Sign in with your invited Google account to access your private coaching record across devices.

If the requested model or allowed providers change, chat pauses until you review the updated notice and consent to continue coaching chat. You can still log activities in **Week** and manage your coaching record in **Settings**. After you agree, each browser tab starts a fresh coaching conversation. Earlier messages stay visible in their original tab.

The [architecture design](docs/superpowers/specs/2026-12-28-coach-jack-architecture-design.md) describes how consent, weekly views, conversation recovery, proposals and deletion previews work together.

## Local development

Use Node.js 24. Install dependencies and run the web verification suite from the repository root.

```sh
npm ci
npm run verify
```

Verification runs the deterministic web and Convex tests, type-checks the app and smoke tests, and builds the frontend. The tests use fictional records, a mocked model gateway, and fake mail. They require no Convex account, Google session, Kilo key, or Resend key.

For interactive development, follow the [local route setup](docs/coach-jack-pilot.md#verify-locally) to run Convex and Vite. The anonymous local Convex deployment needs no access token.

## Hosted acceptance

In GitHub Actions, run [Hosted acceptance](.github/workflows/hosted-acceptance.yml) from `main`. The workflow provisions a disposable development deployment and fictional test accounts. See the [pilot runbook](docs/coach-jack-pilot.md) for configuration and the [coaching evaluation rubric](docs/evals.md#recommended-release-checks) for release criteria.
