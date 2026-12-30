# Answer activity log status questions in Coach

Coach answers activity log status questions in ordinary chat. It reads the current coaching record for general questions and uses the activity log confirmation when the question refers to a specific save and Coach can identify it. A status-only turn preserves any activity log draft or pending proposal so the person can return to their review.

When several logged activities match, Coach reports the matching entries and asks which one the person means if the question requires a specific outing. If a status exchange intervenes between a date clarification and a short reply such as “Yesterday,” Coach confirms which activity the reply refers to. An explicit answer such as “The ride was yesterday” can continue the report.

A clear report or a direct answer to its pending clarification can open an activity log draft. Coach asks for clarification when the intent is uncertain. The person authorizes logging with **Save activity**.

When a message checks one activity and reports a different outing, Coach answers the status question and drafts the new report. A message that combines a status question with advice preserves pending reviews. If asked to log an activity only if it is missing, Coach checks the record first and asks whether to draft it if it finds no match.

The first step uses the model covered by the person's current consent and runs before a new turn can supersede an open review. The server can answer a status lookup from authorized record data. It grants draft access only for a clear new report or a direct answer to a pending clarification, after checking consent and that the request is still the latest. This keeps a status reply from invalidating a previous review and lets straightforward status checks finish in one model call. Verify that the server enforces the read-only route with a scripted model and that the hosted model distinguishes status questions from new reports.
