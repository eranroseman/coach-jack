# Agent instructions

Use fictional accounts and disposable records to develop and evaluate Coach Jack. Keep coaching data, captured model requests and replies, credentials, and browser session files out of Git and review artifacts.

Reserve `.local/` for files a documented workflow requires and the private captures or exports an active task needs across runs. Keep only the minimum. Remove them after the check or handoff.

## Git

Merge into the base branch locally and push it in the same operation. Fetch before reporting that something is missing from the remote.

## Use existing access

Use the authenticated CLI, CI, or connected tools for logs, run IDs, deployment details, and test results. Before writing to the live deployment, resolve the app's configured target and confirm the deployment's exact name. Set up and access credentials through the service's secret store. Report only setting names or status.

Run authorized release checks with disposable fixtures, monitor CI until it finishes, and collect redacted evidence yourself. Automate repeatable checks that depend on someone signing in or relaying results.

Check available tools first. Ask only for a decision, authorization, or access you still need. Name the blocker and the smallest action that resolves it.

## Design discipline

Eliminate the problem > add a mechanism > add a rule.

Use the first option that solves the problem. Unenforceable rules go stale silently. If prose is the only option, **say which approaches you tried and why they were unavailable** so the next reader can decide whether to try again.

## Task reports

The subagent-driven development skill keeps reports in an uncommitted `.superpowers/sdd/` workspace and deletes it at Finish. For each Concern, name a durable destination such as an issue, a spec entry, or a recorded decline. Record each Concern's disposition at its destination before closing the workspace.

## Agent skills

### Issue tracker

Use `gh` to manage this repository's [GitHub Issues](docs/agents/issue-tracker.md).

### Triage labels

Use the [default triage labels](docs/agents/triage-labels.md).

### Domain docs

Maintain one domain context with a root [glossary](GLOSSARY.md) and [ADRs](docs/adr/). Follow the [domain documentation instructions](docs/agents/domain.md).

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
