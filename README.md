# Coach Jack

Coach Jack is an invite-only web app for physical activity coaching. Sign in with your invited Google account to talk with Coach Jack, log activities and review your weekly action plan across devices.

If the model or allowed providers change, chat pauses until you review the updated notice and consent to continue coaching chat. You can still log activities in **Week** and manage your coaching record in **Settings**. After you agree, each browser tab starts a fresh coaching conversation. Earlier messages stay visible in their original tab.

## Reminders

In **Settings**, confirm your time zone, choose **Weekly check-in** or **Planned activities**, and save your preferences. Email reminders work with the browser closed.

- Weekly check-ins default to Sunday at 6 PM in your time zone.
- Planned activities need a date. Set a fallback reminder time for activities with no agreed time. If you leave it blank, only activities with both a date and a time get reminders.

## Local development

Use Node.js 24. Run these commands from the repository root with fictional records. The checks need no service credentials.

```sh
npm ci
npm run verify
```

See [Contributing](CONTRIBUTING.md) to run the app locally, test a change or check the browser flows.

## Documentation

| I want to…                    | Start here                                                                                                                                                                                    |
| ----------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Change how Jack coaches       | [First coaching edit and research](docs/coaching.md) · [Coaching guidance](prompts/coach-system.md#coaching-guidance)                                                                         |
| Evaluate a coaching change    | [Scenarios and review rubric](docs/evals.md)                                                                                                                                                  |
| Understand the current app    | [Glossary](GLOSSARY.md) · [Architecture](docs/architecture.md) · [Progress calculations](docs/progress.md)                                                                                    |
| Explore the planned expansion | [Six-pillar design](docs/superpowers/specs/2026-12-31-lifestyle-coaching-design.md) · [Architecture decisions](docs/adr/)                                                                     |
| Run or release a candidate    | [Hosted acceptance](docs/operations/hosted-acceptance.md) · [Deployment and recovery](docs/operations/deployment-and-recovery.md) · [Prompt publishing](docs/operations/prompt-publishing.md) |
