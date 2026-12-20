# Feature Specification: Booking Deletion

**Feature Branch**: `20261220-booking-deletion`
**Created**: 2026-12-20
**Status**: Draft
**Input**: Allow deleting a booking so it no longer appears in the database or the booking list.

## User Problem

Duplicate or test bookings that were rejected or cancelled stay in the booking list and in the
database forever. Administrators need to remove them completely.

## User Scenarios & Testing

### User Story 1 - Delete a closed booking (Priority: P1)

An administrator opens a rejected or cancelled booking, chooses **Delete booking** from
**More actions**, confirms, and returns to the booking list, where the booking no longer appears.

**Independent test**: Delete a cancelled booking without payments and verify that the booking,
its history, local documents, calendar links and pending-free integration jobs are gone, while
its customer remains.

1. Given a rejected or cancelled booking without money movements, when an administrator confirms
   the deletion, then the booking and all its dependent records are permanently removed.
2. Given a successful deletion, then the administrator is taken back to the booking list.
3. Given an operator who is not an administrator, then the action is not offered and the server
   refuses it.

### Edge Cases

- A booking in any other state cannot be deleted; it must be rejected or cancelled first.
- A booking with recorded payments, a bank payment operation, bank reconciliation proposals,
  issued or in-progress invoices, or non-estimate Holded documents cannot be deleted, so financial
  records are never lost.
- A booking whose Google Calendar event has not been confirmed as deleted, or that still has a
  pending or running integration job, cannot be deleted until that work finishes.
- A concurrent state change or a second deletion request fails safely without partial deletion.

## Non-Goals

- Deleting documents in Holded or events in Google Calendar.
- Deleting the customer, who may have other bookings.
- Soft deletion, restore, or an undo period.

## Security and Privacy

- Only active administrators may delete; the role is read from the database, never the client.
- The booking id is validated at the action boundary. Deletion is irreversible, so the UI asks for
  explicit confirmation.
- Logs record the booking id and actor id only, never customer data.

## Operational Impact

- The WordPress intake cursor only moves forward, so a deleted booking is not re-imported unless
  the cursor is reset.
- The audit trail of a deleted booking is deleted with it; the structured log keeps the deletion
  event.
