# Implementation Plan: Booking Deletion

**Branch**: `20261220-booking-deletion` | **Date**: 2026-12-20 | **Spec**: [spec.md](spec.md)

## Summary

Add an administrator-only Server Action that hard-deletes a rejected or cancelled booking with no
financial records, after locking it and re-checking eligibility in one transaction.

## Technical Context

- **Stack**: Next.js 16 Server Actions, Prisma 7, Zod 4, next-intl.
- **Domain rule**: `modules/booking/deletion.ts` holds the pure eligibility rule, shared by the
  page (to offer the action) and the service (to enforce it).
- **Service**: `modules/booking/services/deletion.ts` locks the booking row with
  `SELECT ... FOR UPDATE`, re-reads the state and dependent records, refuses with a typed
  `BookingDeletionError`, deletes the booking's integration jobs (matched by idempotency key) and
  then the booking. Existing `onDelete: Cascade` relations remove history, documents, issuances,
  calendar links and operation events.
- **Action**: `modules/booking/actions/deletion.ts` requires an `ADMINISTRATOR`, validates the
  id, calls the service, logs `booking_deleted`, revalidates the list and redirects to it.
- **UI**: a destructive **Delete booking** item in **More actions**, shown to administrators for
  eligible bookings, with an irreversible-action warning and a confirmation button.
- **Localization**: new labels and error reasons in `en`, `es` and `ca`.

## Data Model, API, and Migration

No schema or migration changes. Relations that restrict deletion (bank payment operations and
reconciliation proposals) are checked before deleting.

## Verification

- Unit-test the eligibility rule for each refusal reason and the allowed cases.
- Run `pnpm lint`, `pnpm format:check`, `pnpm typecheck` and `pnpm test`.
- Manually delete a cancelled booking on the preview and confirm it disappears from the list.
