# Agent instructions

## Data handling

Use fictional accounts and disposable records for development and evaluation. Keep real users' coaching data, captured model requests and replies, credentials, and browser session files out of Git and review artifacts. Synthetic test data and captures may be included in Git and review artifacts. Keep live service credentials out of Git and review artifacts, including credentials used for synthetic tests.

Keep only workflow-required files and private captures or exports needed across runs in `.local/`. Remove them after the check or handoff.

## Git

Merge into the base branch locally and push it in the same operation. Fetch before reporting that something is missing from the remote.

## Use existing access

Get logs, run IDs, deployment details, and test results through the authenticated CLI, CI, or connected tools. Use the service's secret store for credentials and report only setting names or status.

Before writing to a live deployment, resolve the app's configured target and confirm the exact deployment name. Follow the [deployment runbook](docs/operations/deploy-and-recover-coach-jack.md) for promotion or recovery.

For release qualification, follow [hosted verification](docs/operations/run-hosted-tests-and-verify-releases.md#verify-a-release-attempt). Monitor authorized checks to completion and collect redacted evidence yourself. Automate repeatable checks that require sign-in or relayed results.

When a decision, authorization, or access is still needed, name the blocker and the smallest action that resolves it.

## Design discipline

Eliminate the problem > add a mechanism > add a rule.

Use the first option that solves the problem. If prose is the only option, **record what you tried and why it was unavailable**.

## Task reports

For subagent-driven development, give every Concern a durable destination such as an issue, a spec entry, or a recorded decline. Finish when every disposition is recorded at its destination, then close the uncommitted `.superpowers/sdd/` workspace.

## Agent skills

### Issue tracker

Use `gh` for GitHub Issues. Follow the [issue tracker workflow](docs/agents/issue-tracker.md) for ticket references, publishing, and Wayfinder.

### Triage labels

Triage issues with the [default label mapping](docs/agents/triage-labels.md).

### Domain docs

For domain terms and decisions, follow the [single-context glossary and ADR workflow](docs/agents/domain.md).

<!-- BEGIN:convex-agent-rules -->

## This is NOT the Convex you know

<!-- prettier-ignore -->
This version of Convex may differ from your training data: APIs, conventions and
recommended components may all have changed. Before writing any Convex code,
read `node_modules/convex/docs/what-to-use-when.md` first, then the relevant
guide in `node_modules/convex/docs/`. They match the installed version.

<!-- prettier-ignore -->
If your user has no Convex account, `npx convex dev` runs a backend on this
machine only. To put the app online without an account, follow
`node_modules/convex/docs/auth.md`.

`npx convex dev` adds this block back if it's removed, so commit it with your
work.

<!-- To turn this off, run npx convex ai-files disable. -->
<!-- END:convex-agent-rules -->
