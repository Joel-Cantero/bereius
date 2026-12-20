# Feature Specification: Booking Final Settlement

**Feature Branch**: `20261217-booking-final-settlement`
**Created**: 2026-12-17
**Status**: Implemented
**Input**: Review the actual attendance and the condition of the house; send
the revised estimate as the final contract; match the last bank payment and
send the final invoice to close the booking.

## User Scenarios & Testing

### User Story 1 - Agree on the final balance (Priority: P1)

An operator opens a confirmed booking, starts the stay review, records actual
attendance and decides whether to credit the full security deposit. The operator
checks the revised estimate, then explicitly sends it as the final contract.

**Independent test**: For a booking with a recorded advance and deposit, review
the final attendance and send the document once with the deposit credited and
once on a separate booking with the deposit retained.

1. Given a confirmed booking, when the operator starts the review, then the
   booking moves to **Review stay** without sending any document.
2. Given a revised estimate, when the operator approves and sends it, then the
   client is asked to pay the revised stay price minus the recorded advance
   and, if the house was left in good condition, the full deposit.
3. Given an unconfirmed delivery, then the booking does not enter
   **Awaiting final payment**, and the operator can see why.

### User Story 2 - Close the booking after the final payment (Priority: P2)

An operator explicitly matches the final bank movement to the booking. The
customer receives the second invoice, and the booking is only then marked
**Completed**.

**Independent test**: With a sent final contract and its exact balance, choose
an eligible incoming bank movement and verify reconciliation, invoice delivery
and completion.

1. Given a booking awaiting final payment, when the operator matches an
   unassigned incoming transfer for the exact balance, then the final invoice
   is issued, the receipt is reconciled, and the final invoice is sent.
2. Given that invoice issuance, reconciliation or sending has not been
   confirmed, then the booking remains open and shows the outstanding step.
3. Given a repeated submission, an already-used movement or concurrent
   operators, then there is at most one final invoice and one final receipt,
   and the original advance payment and invoice remain unchanged.

### Edge Cases

- The original estimate is updated in Holded, but the original terms and
  document contents remain available in the booking's history. The advance
  invoice is never modified.
- A booking without verifiable original terms or evidence of the advance and
  deposit requires operator review before a final contract can be sent. The
  current catalogue price is never used as a fallback. When only the agreed
  unit price is missing (for example, an imported booking), the operator enters
  it from the original estimate during the stay review, and it is stored and
  recorded in the review history.
- A partial, excess or already-linked transfer cannot close the booking.
- A zero or negative balance, refund or disputed deposit is not reconciled
  against a fictitious transfer. These cases are held for operator review and
  are outside the automated positive-balance flow.
- Prior completed bookings are not reopened, reissued or resent. Bookings in
  the retired **Invoiced** state move to **Awaiting final payment** with an
  audit entry, and nothing is sent until an operator acts on them.
- Uncertain external writes require evidence before any repeat operation.

## Requirements

### Functional Requirements

- **FR-001**: Show the workflow **Review request → Awaiting advance → Confirmed
  → Review stay → Awaiting final payment → Completed**. Keep cancellation
  and rejection distinct from completion.
- **FR-002**: Allow only authorized operators to review confirmed bookings,
  enter the actual attendance and choose whether the whole deposit is credited.
  Preserve the original quotation terms and recorded advance separately.
- **FR-003**: Apply the unit rate agreed on the original estimate and the
  minimum billable attendance to the actual attendance, preserve booked
  dates, and make the result and offsets visible before the operator sends
  the revised estimate.
- **FR-004**: Update the original estimate and send it as the final contract. Enter
  **Awaiting final payment** only after successful dispatch.
- **FR-005**: Require a human selection of an unused incoming bank movement
  for the exact outstanding amount in the booking currency. Preserve separate
  records of the initial and final payments.
- **FR-006**: Close the booking only after the final invoice, bank
  reconciliation and accepted dispatch are recorded. Do not equate dispatch
  acceptance with delivery to a mailbox.
- **FR-007**: Surface each external failure, keep a durable audit record of
  money and booking changes, and prevent duplicate financial operations.
- **FR-008**: Do not trigger payment, invoicing or delivery for existing
  bookings merely by deploying this feature.

### Key Entities

- **Stay review**: Actual attendance, decision on the security deposit,
  agreed balance and authorization to send the final contract.
- **Final contract**: Revised estimate that requests the balance after the
  advance and any refundable deposit have been credited.
- **Final settlement**: The selected transfer, reconciled payment, final invoice
  and dispatch outcome for one booking.

## Security & Privacy Implications

- Require the same server-side operator authorization as existing finance
  actions, and verify booking, document and movement ownership on every action.
- Never trust amounts or recipients from the browser. Restrict communications
  to the booking's authorized customer recipients. Keep personal information
  and external credentials out of operational logs.
- Use synthetic bookings, bank movements and recipients in preview.

## Success Criteria

- **SC-001**: The exact final balance and its breakdown are visible before
  sending for every supported positive-balance stay, both when the deposit is
  credited and when it is retained.
- **SC-002**: One end-to-end rehearsal produces one final contract, one final
  payment and one final invoice, retaining the original terms and leaving
  the advance invoice unchanged.
- **SC-003**: Invalid transfers, concurrent submissions and unresolved
  external failures produce no duplicate invoice or premature completion.
- **SC-004**: A rehearsal against migrated synthetic data sends no unsolicited
  communications and leaves pre-existing completed bookings unchanged.

## Assumptions

- The final contract is the original Holded estimate updated in place,
  not a separate document.
- Final payment is confirmed by manual bank-movement reconciliation only.
- The deposit is credited in full or retained in full.

## Implementation Notes

- `BookingState` replaces `INVOICED` with `REVIEWING_STAY` and
  `AWAITING_FINAL_PAYMENT`. `BookingAuditState` keeps `INVOICED` so earlier
  history stays readable.
- `modules/booking/services/final-settlement.ts` starts the review and sends
  the final contract. The estimate keeps the agreed unit price and receives a
  negative advance line and, when the house was left clean, a negative
  returned-deposit line without VAT. The Holded total must equal the balance
  before the estimate is sent.
- `modules/banking/services/final-payment-operation.ts` converts the updated
  estimate into the final invoice, records and reconciles the exact payment,
  sends the invoice and completes the booking. It mirrors the advance payment
  operation and can be resumed from the booking page.
- Final payments can be linked from the booking page or from an income on the
  bank movements page, which lists bookings whose final balance equals the
  income exactly ahead of advance candidates.
- An unconfirmed final contract delivery can be retried only after the
  operator checks Holded.
