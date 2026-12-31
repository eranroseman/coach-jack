# Domain docs

How the engineering skills use this repo's domain documentation. The repo has a single context.

## Before exploring

Read [`GLOSSARY.md`](../../GLOSSARY.md) and consult the relevant sections of the [architecture guide](../architecture.md) and any related ADRs under `docs/adr/`.

## Use the glossary's vocabulary

When your output names a domain concept (in an issue title, a refactor proposal, a hypothesis, a test name), use the term as defined in the glossary, not a synonym it lists under _Avoid_.

If the concept you need isn't there, either you're inventing language the project doesn't use (reconsider) or there's a real gap (note it for `mattpocock:domain-modeling`).

## Flag ADR conflicts

If your output contradicts an existing ADR, say so explicitly rather than silently overriding it:

> _Contradicts [ADR 0003 (keep planned and completed actions distinct)](../adr/0003-planned-and-completed-activities.md). Reopen it because…_
