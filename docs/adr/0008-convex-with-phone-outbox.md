# Keep Convex and build a small offline store on the phone

People need to view this week's plan and log actions without a connection, and Convex has no offline storage. We keep Convex and add an encrypted copy of the week and a queue of unsent logs on the phone. Convex suits approvals, replies that finish after the app closes, and reminders checked just before delivery, and its existing rules and tests carry over. This choice holds while offline use stays this small and the [iPhone proof](../iphone-app-design.md#the-iphone-proof) passes.

## Considered options

- **Supabase with the same phone store.** It has documented Apple sign-in for native apps. It would mean rewriting the backend, and long AI replies need extra queueing.
- **Supabase with PowerSync.** It has the most proven offline layer, and it becomes the better choice if people need to edit plans offline. It adds a second company that holds coaching data and a higher monthly cost.
- **Firebase.** Its offline queue can drop a write that the server rejects.
- **Coaching data only on the phone.** It offers the most privacy. A lost phone would lose the record, and a reply that finishes while the app is closed would have nowhere to go.
