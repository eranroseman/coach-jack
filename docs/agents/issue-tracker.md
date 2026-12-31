# GitHub issue tracker

Issues and specs live as GitHub issues. Run `gh` from inside the clone so that it infers the repo.

Link current guidance to the repository’s [documentation index](../../README.md#documentation) using its GitHub URL. Link historical evidence to the full commit SHA it describes.

## Requests from skills

- **Publish to the tracker.** Create a GitHub issue.
- **Fetch a ticket.** Read its body, comments, and labels with `gh issue view <number> --json body,comments,labels`.

A bare `#42` may be an issue or a PR. Try `gh pr view 42`, then `gh issue view 42` if the PR lookup finds no match.

Use `gh issue --help` for command syntax and `--body-file` for multiline bodies and comments.

## Pull requests as a triage surface

**PRs as a request surface: no.**

## Wayfinding operations

### Structure

- **Map.** Use one issue labelled `wayfinder:map`.
- **Child ticket.** Add a GitHub sub-issue with its `wayfinder:<type>` label. If sub-issues are unavailable, list the child in the map's task list and start the child body with `Part of #<map>`.
- **Dependency.** Add a native blocking edge with `gh api --method POST repos/<owner>/<repo>/issues/<child>/dependencies/blocked_by -F issue_id=<blocker-db-id>`. Get the blocker's numeric database ID with `gh api repos/<owner>/<repo>/issues/<n> --jq .id`. If native dependencies are unavailable, start the child body with `Blocked by: #<n>, #<n>`.

### Working a ticket

1. **Find the frontier.** Select the first open, unassigned child in map order with zero open blockers. Read `issue_dependencies_summary.blocked_by`, or verify that every issue on the fallback `Blocked by` line is closed.
2. **Claim.** Run `gh issue edit <n> --add-assignee @me` as the session's first write. Leave the ticket assigned to the driving developer.
3. **Resolve.** Comment with the answer, close the ticket, and add a linked, one-line decision to the map's **Decisions so far**.
