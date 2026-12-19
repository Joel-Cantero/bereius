# Implementation Plan: Booking Detail Redesign

**Branch**: `20261218-edit-booking-stay` | **Date**: 2026-12-18 | **Spec**: [spec.md](spec.md)

## Summary

Restructure the existing booking detail Server Component into a compact action header, a
conditional attention card, a responsive summary row for progress and customer, and concise
payment, document, and history cards below. Keep existing server actions and provider status
components; change only their composition and supporting presentation.

## Technical Context

- **Stack**: Next.js 16 App Router, React 19, TypeScript 6, next-intl, Tailwind CSS 4.
- **Rendering**: Keep data loading and derived workflow state in the Server Component. Use the
  existing client action forms, progress dialogs, and Base UI dialog primitives.
- **Persistence and APIs**: None changed.
- **Localization**: Add all new visible labels to `messages/en.json`, `messages/es.json`, and
  `messages/ca.json`.
- **Testing**: Extend `tests/unit/booking-detail-page.test.tsx`; run the focused test, lint,
  typecheck, and unit tests.
- **Deployment and migration**: No changes.

## Design Decisions

1. The stay summary appears once in the header. The progress card is a vertical timeline of the
   lifecycle states: completed states show a green tick, the actual state is highlighted, and
   each operational check (quote, payment, reserve invoice, calendar, confirmation mail) appears
   under the state that performs it. Rejected and cancelled appear as alternative outcomes.
   Each state's description appears in a tooltip on its info icon, on hover, focus or tap.
   The operational checklist remains separate from those explanations.
2. A small client-side dialog wrapper hosts secondary forms and maintenance controls, while the
   state-specific primary action remains immediately available.
3. Only actionable or uncertain issues populate the attention card. Successful states remain in
   the progress checklist.
4. Payment candidates, amounts, and recorded payments share one card.
5. The customer panel shows a compact summary; detailed Holded differences stay collapsible.
6. The history component displays the newest five entries and puts older entries in a native
   disclosure.

## Data Model, API, and Migration

No data model, API contract, migration, Docker, environment, or deployment changes.

## Verification

- Test current-state primary actions, grouped sections, hidden empty-attention state, progress
  statuses, terminal booking states, and history disclosure behavior.
- Assert new labels in all three supported locales.
- Run the focused booking detail test, `pnpm lint`, `pnpm typecheck`, and `pnpm test`.
- Manually inspect the responsive booking page at desktop and mobile widths before deployment.
