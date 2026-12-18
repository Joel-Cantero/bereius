# Feature Specification: Amplify-Native Sessions

**Feature Branch**: `20261218-amplify-native-sessions`  
**Created**: 2026-12-18  
**Status**: In progress (revocation and preview verification pending)

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Sign in using one session (Priority: P1)

An active staff member opens a sign-in link on the approved domain and reaches
their console without needing a second session.

**Independent Test**: Sign in with an existing staff identity and verify that
the current account and role are unchanged. Sign in with an unlinked identity
with the same email and verify that it cannot access or change staff data. An
unlinked identity completing registration creates a pending account only if
the email is not already in use.

### User Story 2 - Keep account controls working (Priority: P1)

Members retain sign-out, session listing, session limits, revocation, and fresh
verification for session revocation, data exports, and account deletion.

**Independent Test**: Sign in from two browsers, revoke one session from the
other, and verify that only the revoked browser loses access. Verify that
export and deletion cannot proceed without fresh verification from the current
session. Verify that a legacy-only browser is asked to sign in again.

### User Story 3 - Simplify hosted settings (Priority: P2)

The site name, support address, logo, and color are configured together.
Operators can deploy to the approved domain without setting a redundant login
URL or brand variables by hand.

**Independent Test**: Start a hosted preview with the four redundant settings
absent. Verify the name and support address and complete login. Verify that the
existing self-hosted configuration still works.

### Edge Cases

- Pending, disabled, expired, or revoked identities do not gain access.
- An unapproved host or return URL cannot serve as a trusted login destination.
- The identity service is unavailable during sign-in or a sensitive action.

## Requirements *(mandatory)*

- **FR-001**: Use one verified hosted session and enforce existing member
  status and role on protected operations. Matching email alone never grants
  access or links an existing account.
- **FR-002**: Preserve logout, session revocation and limits, and all
  current-session and freshness checks on sensitive actions.
- **FR-003**: Remove the hosted dependency on the legacy login URL without
  trusting arbitrary request hosts or weakening cross-origin checks.
- **FR-004**: Use the brand configuration for hosted name, support address,
  logo, and color. Preserve self-hosted defaults and validation.
- **FR-005**: Preserve integration encryption, existing role assignments,
  and business records. Do not remove or rotate the encryption secret.

### Security and Privacy

Only the approved application origins can initiate sensitive mutations.
Reject unsigned, revoked, or ambiguous sessions and avoid disclosing
credentials in page data, redirects, or logs. Session changes do not make
login, console, or account-security pages indexable.

## Success Criteria *(mandatory)*

- **SC-001**: Sign-in, authorization denial, sign-out, and individual and
  bulk revocation all pass in independent browsers on the approved preview
  domain without the legacy login URL configured.
- **SC-002**: All stale, cross-account, and revoked-session cases in the
  sensitive-action tests are denied.
- **SC-003**: The preview starts with zero manually configured brand settings
  and displays the expected site name and support address.

## Decisions

- A hosted session is bound to a member only within 5 minutes of identity
  verification; afterwards a revoked browser must sign in again. A browser
  revoked within those first 5 minutes may complete binding once more.
- Fresh verification is measured from the identity verification time.
- Renewing a hosted session extends its existing Bereius binding without
  resetting when the member last verified their identity.
- Revocation ends the Bereius session; the identity provider session expires
  on its own schedule but grants no console access.
- Email-link reauthentication for account deletion is unavailable when hosted.

## Assumptions

- Existing staff retain their linked identities and roles.
- Legacy hosted sessions may require a new sign-in at cutover.
- Production remains unchanged until preview verification and approval.
