# Agent instructions

This repository contains the Coach Jack web app and its Convex backend. Use fictional accounts and disposable records for development and evaluation. Keep coaching data, captured model requests and replies, credentials and browser session files out of Git and review artifacts.

Reserve `.local/` for files required by a documented workflow and the minimum private captures or exports an active task needs across runs. Remove those files when the dependent check or handoff is complete.

## Git

Merge branches locally into the base branch and push the base branch in the same motion; fetch before claiming something is absent from the remote.

## Use existing access

Retrieve logs, run IDs, deployment details, and test results through the authenticated CLI, CI, or connected tools. Resolve the live deployment from the app's configured target and confirm its exact name before writing. Use credentials in place through the service's secret store and report only setting names or status.

Run authorized release checks with disposable fixtures, monitor CI through completion, and collect the redacted evidence yourself. Automate repeatable verification that would otherwise require someone to sign in or relay a result.

Ask the user only for a decision, authorization, or access you still need after checking the available tools. Name the specific blocker and the smallest action that resolves it. Direct credential setup to the service's secret store.

## Design discipline

Eliminate the problem > add a mechanism > add a rule.

Climb from the top and stop at the first rung that holds. A rule nobody can
enforce goes stale silently. When prose really is the last resort, **say which
higher rungs you tried and why they were unavailable**, so the next reader can
tell whether to re-attempt the climb.

## Task reports

The SDD skill never commits its `.superpowers/sdd/` reports, and its Finish step
deletes the workspace. When writing a report, name a durable destination for
each Concern: an issue, a spec entry or a recorded decline. Close a plan's
workspace only after every Concern's disposition has landed there.

## Agent skills

### Issue tracker

Issues live in this repo's GitHub Issues; use `gh`. See `docs/agents/issue-tracker.md`.

### Triage labels

Use the default label names. See `docs/agents/triage-labels.md`.

### Domain docs

Single-context: one `GLOSSARY.md` at the root and ADRs in `docs/adr/`. See `docs/agents/domain.md`.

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
