# Coach Jack

Coach Jack is an invite-only web app for physical activity coaching. Sign in with an invited Google account. Chat in **Coach**, log and review activities in **Week**, and manage your record in **Settings**.

Access your coaching record across devices. Each browser tab keeps its own conversation history. If the model or allowed providers change, agree to the updated notice to resume chat. **Week** and **Settings** stay available.

## Reminders

In **Settings**, confirm your time zone, choose reminders, and save your preferences.

- **Weekly check-in** defaults to Sunday at 6 PM in your record's time zone.
- **Planned activities** reminders need a date and time. Set a fallback time for activities with an agreed date and open time.

## Documentation

| I want to…                    | Start here                                                                                                                                                   |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Run the app or test a change  | [Contributing](CONTRIBUTING.md)                                                                                                                              |
| Change how Jack coaches       | [First coaching edit](docs/edit-coaching-guidance.md) · [Coaching guidance](prompts/coach-system.md#coaching-guidance)                                       |
| Evaluate a coaching change    | [Review instructions and criteria](docs/operations/run-hosted-tests-and-verify-releases.md#review-a-coaching-change)                                         |
| Understand the current app    | [Glossary](GLOSSARY.md) · [Architecture](docs/architecture.md) · [Progress calculations](docs/architecture.md#how-progress-is-counted)                       |
| Explore the planned expansion | [One plan across all six pillars](docs/adr/0004-lifestyle-coaching.md) · [Architecture decisions](docs/adr/)                                                 |
| Test a hosted candidate       | [Hosted tests and release verification](docs/operations/run-hosted-tests-and-verify-releases.md)                                                             |
| Release or recover the app    | [Deployment and recovery](docs/operations/deploy-and-recover-coach-jack.md) · [Prompt publishing](docs/operations/publish-and-roll-back-coaching-prompts.md) |
