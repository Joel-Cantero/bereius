# Feature Specification: Booking Detail Redesign

**Created**: 2026-12-18
**Status**: Approved

## User Problem

Booking operators find the detail page difficult to scan because booking identity, workflow,
alerts, documents, payment data, and actions are spread across a long sequence of equally
weighted sections. The page repeats the booking state and stay details, while operational
problems are not collected in one place.

## Expected Behavior

- Keep the customer name, stay dates, headcount, and board type in a compact header with the
  most relevant action. Show the current booking state in the progress card.
- Collect actionable failures and uncertain external outcomes in one attention area.
- Place the progress and customer cards before payments, documents, and history. Show quote,
  payment, calendar, confirmation email, and invoice progress together.
- Show all active lifecycle states, mark the current one, and explain each state in a
  tooltip on its info icon (hover, focus or tap).
  Opening a state description is informational and does not change the booking.
- Group money, documents, and customer data into compact cards; keep the history focused on the
  five latest events and allow older events to be expanded.
- Put less frequent actions behind a single accessible “more actions” dialog.
- Remove repeated stay details, the section-jump navigation, the duplicated next-action card,
  and the standalone lifecycle progress strip.
- Preserve existing authorization, action semantics, localized copy, and all current booking
  workflows.

## Users and Roles

Authorized booking operators and administrators who review and manage reservations.

## Acceptance Criteria

1. Operators can identify the booking, its current state, and the next useful action from the
   header without scrolling.
2. Attention-worthy quote, payment, calendar, mail, or invoice outcomes are visible together;
   the attention card is absent when there is nothing requiring attention.
3. The progress card reports the current state of quote, payment, calendar, confirmation mail,
   and invoice without claiming external delivery when only provider acceptance is known.
4. Payment details and matching bank movements appear in one section; documents and customer
   information are each presented once.
5. Five newest history entries are visible by default; earlier events remain available.
6. Secondary actions remain available through keyboard-accessible controls.
7. English, Spanish, and Catalan render the redesigned interface without missing messages.
8. Existing action, permission, and external-integration behavior remains unchanged.

## Non-Goals

- Changing booking state transitions, payment reconciliation, quote generation, email sending,
  calendar synchronization, Holded behavior, persistence, or authorization.
- Adding a new database model, migration, API endpoint, or background process.
- Deploying or publishing the redesign.

## Edge Cases

- Rejected and cancelled bookings show their current state without the active progress checklist.
- Missing, failed, pending, or ambiguous provider operations must remain clearly distinguishable.
- Long customer names, translations, and payment descriptions must wrap without breaking the
  responsive layout.
- A Google-created calendar event must not bring back the redundant manual calendar link.

## Security and Privacy

The page remains authenticated and non-indexable. It must not expose provider credentials,
untrusted provider errors, or additional customer data. All server actions retain their
existing authorization and server-side validation.

## Operational Impact

No schema, runtime, deployment, or integration changes are expected. Verification uses
localized component tests, lint, typecheck, and the unit suite.
