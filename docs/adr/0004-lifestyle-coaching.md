# Use one weekly action plan across all six pillars

Someone can focus on sleep and keep a walking routine. The six-pillar design puts new actions and ongoing routines in one weekly action plan so the person can review them in a single weekly check-in. A planned action can serve several goals, so pausing a goal requires checking which actions still serve another active goal. [Weekly action plan views](../architecture.md#weekly-action-plan-views)

The six-pillar rollout starts with fresh coaching records because the original physical activity pilot used test accounts. The deployment runbook covers the [backfill for historical substitution declines](../operations/deploy-and-recover-coach-jack.md#carry-forward-historical-substitution-declines) on compatible deployments.

The rollover worker processes overdue routine weeks in bounded batches. Pagination for unusually large goal and routine collections was deferred to preserve the full goal list and keep time-zone reindexing atomic.
