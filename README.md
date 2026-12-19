# Web app

A generic, production-minded architecture for **self-hosted, Dockerized web applications**. It is a full-stack Next.js app with a user interface (UI), application programming interface (API), and Server Actions backed by PostgreSQL. It runs on constrained hardware such as a Raspberry Pi and can move to a virtual private server (VPS) with minimal changes.

The non-negotiable engineering principles for this architecture live in [`.specify/memory/constitution.md`](.specify/memory/constitution.md).

## Stack

- **Language / runtime**: TypeScript on Node.js 24 LTS · **pnpm**
- **Framework**: Next.js (App Router) + React in one full-stack `app`, including UI, server-side rendering (SSR), API routes, Server Actions, and authentication
- **Database**: PostgreSQL via Prisma 7 (driver adapter)
- **Validation**: Zod · **Auth**: NextAuth v4 stable · **Email**: Brevo or Mailjet over HTTPS
- **Testing**: Vitest + jsdom + Testing Library + Playwright
- **Logging**: Pino (structured JSON to stdout)
- **Infra**: Docker + Docker Compose · Traefik ingress · Cloudflare Tunnel (home hosting)
- **CI/CD**: GitHub Actions (GitHub-hosted CI + self-hosted deployment runner)

### Amplify Gen 3 migration

The separate [Amplify configuration](./amplify.jsonc) uses the passwordless
[template](https://github.com/Joel-Cantero/amplify-next-template/tree/605443fe1838d37978797c57c5d25821386a3871)
with one localized `/login` flow. Legacy `/signup` links redirect to `/login` in
Amplify. New identities complete their profile and consent after verification;
existing users sign in directly. Use `aws amplifygen3 local run` after
`pnpm install --frozen-lockfile` and `pnpm db:generate`. Set only
`AUTH_SECRET`; **omit `DATABASE_URL` and `NEXTAUTH_URL`** in Amplify.
[`branding.ts`](./branding.ts) defines the hosted project name, support address,
color, and logo; `PROJECT_NAME`, `SUPPORT_EMAIL`, and `BRAND_COLOR` are not
needed in Amplify. Regenerate [`app/favicon.ico`](./app/favicon.ico) from the
logo SVG when replacing it. Docker still uses the three branding variables.
The platform supplies the backend URL and publishable key. Never put
the relay password in a file. The trusted origin is the platform-forwarded
host of the deployed branch (or loopback when running locally), and
`branding.ts` supplies the canonical site URL for emails and metadata.
Docker remains on the existing NextAuth login, PostgreSQL path, and requires
`NEXTAUTH_URL`.

In Amplify, the Amplify session cookie is the only browser session. After
verification Bereius binds it to a local `Session` row, so the console's
session list, limits, revocation, and 10-minute fresh-verification checks keep
working. Bereius extends an existing binding when Amplify renews the session.
A new binding can only be created within 5 minutes of Amplify sign-in. Revocation
removes the binding, but a session revoked within that initial window can bind
again until the window closes. Legacy NextAuth cookies are
ignored, so hosted users sign in again once after cutover. Email-link
deletion reauthentication is unavailable in Amplify; `AUTH_SECRET` remains
required for CSRF tokens and integration credential encryption.

Amplify verifies the email; a server-side provider ID mapping in `Account`
determines which active Bereius user may obtain a database session. Signing up
requires name and policy acceptance and creates a pending user, not automatic
console access. An operator must review and activate new accounts. A matching
email alone never binds an existing user. Existing sessions must sign in again.

Deploy to `preview` first. The baseline under `migrations/` was generated from a
clean PostgreSQL 17 replay of the Prisma history, including partial indexes and
check constraints. Subsequent Amplify changes require new SQL migrations. Do not
run Prisma migrations on the relay. Browser roles have no direct table access.

For initial transfer only, set `AWS_PROFILE`, `AWS_REGION`, `BEREIUS_APP_ARN`
and an explicit `BEREIUS_IDENTITY_MAP` (legacy user ID to verified Amplify subject,
provided privately). Pipe `node scripts/amplify-import.mjs snapshot-sql` into
`psql -XqAt -v ON_ERROR_STOP=1` on the source, and pipe its output directly into
`node scripts/amplify-import.mjs preview check` for a **synthetic** rehearsal.
Enable pipeline failure propagation. Never send real rows to preview, logs or
disk. `check` rolls back; `apply` commits after checking all rows and identity
links. Only target an empty application schema. Production requires authorization
and a verified backup. Existing OAuth accounts or in-flight work require review.
No sessions, verification codes, export grants or rate limits are copied.

An initial copy is not a live cutover. Leave the original service authoritative,
do not edit both stores, and reconcile changes after freezing source writes.
The Amplify web runtime does **not** run the persistent scheduler. No Holded,
Google Calendar or booking-mail work depends on it: every such step runs inside the
operator request that starts it. Bank movement imports are operator-triggered and
continue one durable page at a time in the authenticated browser. Periodic intake,
customer sync and retention remain unavailable on Amplify without an external worker. Rolling back application
code does not undo a database import.

## Requirements

- Node.js 24 LTS + pnpm (`corepack enable`)
- Docker + Docker Compose (for the local database)

## Getting started (development)

```bash
cp .env.example .env          # fill in AUTH_SECRET, POSTGRES_PASSWORD, ...
pnpm install
pnpm dev                      # runs on http://localhost:3000
```

`pnpm dev` starts the database in Docker via the `predev` hook, then launches Next.js. Run the quality gate (`lint` → `typecheck` → `test`) before opening a pull request. The Spec Kit `after_implement` hook (`speckit.quality-gate`) runs it automatically. Continuous integration (CI) runs static checks, coverage, production E2E, relevant email previews, and production image builds in parallel as the authoritative merge gate. The same gate validates the exact `main` revision before invoking deployment. The mandatory `speckit.compliance-check` verifies that each feature's spec, plan, and tasks remain complete. To change the schema, edit `prisma/schema.prisma` and run `pnpm db:migrate`.

Spec Kit creates every feature branch from an up-to-date `origin/main`. Before the first spec, push
the initial main branch (`git push -u origin main`) and commit or stash tracked changes; otherwise
the mandatory `before_specify` hook stops without creating a branch.

### Scripts

| Script | Purpose |
|---|---|
| `pnpm dev` | Start DB (via `predev`), run Next dev |
| `pnpm build` / `pnpm start` | Production build / start |
| `pnpm lint` · `pnpm typecheck` · `pnpm test` | Static and unit/integration gates |
| `pnpm audit:prod` / `pnpm test:e2e` | Production audit / isolated DB + migrations + build + deterministic standalone smoke tests |
| `pnpm db:migrate` / `db:deploy` | Create+apply (dev) / apply (prod) migrations |
| `pnpm db:studio` | Prisma Studio |
| `pnpm db:backup:dev` / `db:restore:dev` | Logical development DB backup / restore |
| `COMPOSE_FILE=<file> pnpm db:backup` / `db:restore` | Backup / restore an explicitly selected Compose stack |

## Architecture

The application follows the template's App Router organization at the repository root.
The localized layout composes [`SiteHeader`](components/site-header.tsx) and
[`SiteFooter`](components/site-footer.tsx). Route groups under
[`app/[locale]`](app/%5Blocale%5D) separate account entry (`(auth)`),
policies (`(legal)`), and the workspace (`(console)`) without changing public
URLs. Reusable UI primitives live in [`components/ui`](components/ui);
the workspace sidebar and its permission-aware navigation live in
[`modules/console`](modules/console), alongside the other domain modules.

```
Development                     Production
-----------                     ----------
pnpm dev (host)                 Cloudflare Tunnel / DNS
   └── db in Docker (localhost)     └── Traefik
                                         └── app (Next.js)
                                              └── internal network
                                                   ├── migrate (one-shot)
                                                   └── db (PostgreSQL, private)
```

- **Dev** ([`docker-compose.yml`](docker-compose.yml)) runs **only the `db`** (published on
  `localhost:5432`); the app runs on the host with `pnpm dev`.
- **Prod** ([`docker-compose.prod.yml`](docker-compose.prod.yml)) runs `app` behind Traefik, a
  one-shot `migrate` service that applies migrations before `app` starts, and a **private** `db` (no
  public ports). Networks: `traefik_network` (external ingress) + `internal` (private).

## Configuration

All runtime configuration comes from environment variables.

- **Development**: a local `.env` (copy of `.env.example`). Never committed.
- **Production**: **no `.env` file**. The deploy workflow injects values from GitHub into the
  Compose process and containers at runtime. Docker builds use non-secret placeholders only while
  Next.js collects build metadata; real credentials are never baked into the image.

| GitHub **Variables** (non-sensitive) | GitHub **Secrets** (sensitive) |
|---|---|
| `PROJECT_NAME`, `BRAND_COLOR`, `SUPPORT_EMAIL`, `APP_DOMAIN`, `DEPLOY_BASE_DIR`, `RUNNER_NAME`, `LOG_LEVEL`, `TRUST_PROXY_HEADERS` _(optional)_ | `POSTGRES_PASSWORD`, `AUTH_SECRET` |
| `MAIL_ENABLED`, `MAIL_PROVIDER`, `MAIL_FROM`, `MAIL_LOGO_URL` _(optional)_ | `MAIL_API_KEY`, `MAIL_API_SECRET` _(Mailjet only)_ |

`POSTGRES_USER`, `POSTGRES_DB`, `DATABASE_URL` and the image/router names are **derived**
from `PROJECT_NAME` / `APP_DOMAIN`. Production percent-encodes database credentials when it builds
`DATABASE_URL`; for local development, encode reserved password characters in the URL yourself.
`NEXTAUTH_URL` is the canonical external origin (`https://APP_DOMAIN` in production); Auth requests
with a different `Host` or `X-Forwarded-Host` are rejected before NextAuth. `MAIL_ENABLED` is the
single explicit gate for login, signup activation, and existing-account notices. When enabled,
`MAIL_PROVIDER` must be `brevo` or `mailjet`, `MAIL_FROM` must be a verified bare address, and
`MAIL_API_KEY` must be set. Mailjet also requires `MAIL_API_SECRET`. Provider endpoints are fixed in
application code; no runtime endpoint override is supported. Each operation makes one bounded HTTP
submission attempt with no retry or provider fallback.
`BRAND_COLOR` and `SUPPORT_EMAIL` are global requirements used by the web UI and transactional
email; `PROJECT_NAME` supplies the product and legal identity. `MAIL_LOGO_URL` is optional and must
be absolute HTTPS when set for enabled mail; it is ignored while mail is disabled. These public
values are GitHub Variables, never Secrets. Next.js validates the applicable application and
provider configuration during startup, and any malformed required value prevents the application
from becoming ready rather than serving a partially configured instance.
The hardened auth adapter refuses to create unknown users; registration remains a separate product
flow that validates the application's required fields.
Keep `TRUST_PROXY_HEADERS=false` unless Cloudflare is the exclusive route to the origin and the
ingress overwrites `X-Forwarded-Host` and `CF-Connecting-IP` on every request. A private app network
alone is insufficient because a publicly reachable Traefik instance can forward client-supplied
headers. When the guarantee is enforced, set the GitHub Variable to `true`; otherwise forwarded host
and address headers remain ignored and the email limiter uses one conservative shared client bucket.

### Calendar integration

Administrators configure an HTTPS ICS source in **Integrations → ICS calendar**, then select
**Test connection**. The URL is encrypted and write-only because it may contain a feed token.
Operators and administrators can view the source in the **Calendar** sidebar section and navigate
between months; this never imports bookings or changes WordPress availability. All-day departure
dates are exclusive. Timed events are displayed on Europe/Madrid dates, with embedded ICS time zones
honored by the parser.

The source must resolve to public addresses and return HTTP 200 without redirects on HTTPS port
443. Downloads are bounded to 10 seconds and 2 MiB. Missing or unavailable sources have explicit
localized states. Apply the additive `CALENDAR_ICS` migration before deploying this feature. No
additional environment variable is needed.

Booking integration settings also support one writable Google Calendar, separate from the
read-only ICS source. Administrators share the destination calendar with the configured service
account as a writer and save its calendar ID plus credential through Integrations. Paid bookings
remain awaiting payment confirmation until their all-day Google event has been reconciled; the
departure date is exclusive. Google failures preserve the recorded payment and expose a retry in the
booking detail. Confirmed bookings are not backfilled, and cancellation removes the managed Google
event before changing the local booking state. Enable Google Calendar API in the Google Cloud
project; automated tests never use live credentials.

## Deployment

Pushes to `main` trigger [CI](.github/workflows/ci.yml) for validation only. GitHub Actions no
longer deploys to the self-hosted Raspberry Pi.

The pull-request run validates the merge result, and its `Build` job records that validated tree.
When the commit pushed to `main` has the same tree, CI can reuse that result. Any revision whose
tree has not been validated is checked in full.

Production runs on AWS Amplify Gen 3, which tracks pushes to `main` independently of CI.
Validate changes before pushing to `main`, then verify in Amplify that the matching revision
is active and that the production health endpoint responds.

The local SpecKit hooks provide pre-PR feedback. CI is authoritative and requires lint, typecheck,
unit/integration tests with coverage thresholds, SpecKit compliance, a production dependency audit,
a production build, and Playwright smoke tests for routing, CSP, request correlation, and database
readiness against the standalone artifact. Transactional-email tests use a controlled local HTTP
fixture that intercepts only the exact official provider URLs and exercises the real Auth.js
database-session boundary without external traffic.

Application code may be reverted only while it remains compatible with the applied schema. Prisma
migrations are forward-only: recover with a corrective migration in normal operation. For an
incompatible or destructive change, restore a verified backup into a fresh database/volume and
switch traffic only after validation; reverting Git does not reverse schema or data. Public signup
does not introduce automatic or opportunistic pending-user deletion; retained `PENDING` accounts are
part of forward recovery and must remain reusable by later valid submissions.

## Signup and login lifecycle

- **Legacy Docker signup is explicit registration.** Signed-out visitors use `/signup`, `/es/signup`, or
  `/ca/signup` and provide a validated name, normalized email, and one unchecked combined Terms and
  Privacy acceptance. Signup is the only flow allowed to create a `PENDING` user.
- **Login remains existing-user-only.** Ordinary email login resolves only `ACTIVE` users. Unknown
  and pending addresses keep the same private accepted response but receive no login credential;
  the Auth.js adapter's `createUser` method remains an unconditional failure.
- **Mailbox activation owns the transition.** A pending signup receives one newest-only 15-minute
  onboarding link. Its candidate name, locale, `2026-08-18-draft` policy versions, and server time
  stay bound to that credential until atomic consumption activates the same user and inserts one
  immutable policy acceptance. Auth.js alone creates the normal database session and cookie.
- **Existing accounts are not modified.** Signup for an active address returns the same public
  confirmation and privately sends a credential-free localized login notice. It does not change
  profile, acceptance, token, or session data.
- **Pending users are retained for recovery.** A later valid signup reuses the row and supersedes its
  earlier candidate link. Isolated delivery failure removes the unusable newest token without
  restoring its predecessor; the pending account remains safe to retry. No cleanup job deletes it.
- **Limits and availability are shared.** Login and signup share PostgreSQL-backed limits of five
  attempts per trusted client and three per normalized address in 15 minutes. Provider availability
  is a recipient-independent metadata probe cached for 60 seconds; individual send outcomes never
  change shared health.
- **Policy content is product-owned development input.** English, Spanish, and Catalan Terms and
  Privacy Notice pages use the user-authorized `2026-08-18-draft` dummy content. Every page visibly
  identifies it as an unreviewed development draft and not legal advice. A reviewed replacement must
  update the source-controlled copy and version identifiers together; engineering does not determine
  legal sufficiency.
- **Deployment reuses existing infrastructure.** Signup uses the selected HTTP provider, existing
  `AUTH_SECRET`, canonical `NEXTAUTH_URL`, PostgreSQL database, and Auth.js database sessions. It adds
  no runtime service, port, queue, custom session cookie, webhook, or delivery-status persistence.

## Booking pipeline

The booking module (`modules/booking`) replaces the retired n8n workflow. Requests arrive from
the public Gravity Forms form, are reviewed on screen, and become a Holded contact and estimate
on approval. A bank-backed payment selection creates the linked reserve invoice.

- **No queues.** Holded, Google Calendar and booking-mail work runs on demand, inside the operator
  request that triggers it, behind a progress dialog. Each step is recorded in `IntegrationJob` only
  as an idempotency and audit record: it is claimed atomically, so a repeated click never runs it
  twice, and a failure is marked failed and shown with an explicit retry. Nothing processes a record
  later. On self-hosted runtimes, [`instrumentation.ts`](instrumentation.ts) still starts the
  periodic Gravity Forms intake, customer sync and retention. Unpaid bookings remain awaiting
  payment after their deadline.
- **Edit the stay at any time.** From **Other actions → Edit stay**, operators can change the
  arrival, departure, or headcount of a booking in review, awaiting payment, confirmed or invoiced.
  The history records the before and after values. If a Holded estimate exists, the save
  reprices it, updates it in place and resends it when it had been sent; awaiting-payment bookings
  get a fresh payment deadline and their open bank proposals are invalidated, while confirmed
  bookings keep the advance already paid. A created Google Calendar event is moved too. Both run
  inside the save request as recorded jobs, like quote generation; there is no background drain.
  Changing the dates unlinks a manually linked ICS event, which described the old dates. Overlaps
  with other occupying bookings are shown as a warning that the operator can acknowledge. Edits
  are refused while a payment is recorded on an awaiting-payment booking or a bank operation is in
  flight; failed syncs, and jobs left unfinished by an interrupted request for more than 15
  minutes, appear in **Needs attention** with a retry.
- **Quote generation starts immediately on approval.** The app first saves the approval, then
  claims that booking's durable job and waits for Holded while showing a progress dialog.
  A failed immediate attempt is recorded for operator review; it does not undo the approval.
  Approved bookings with an untouched quote job can resume it from Documents without reapproving.
  Approval, rejection and confirmation emails are sent in the same request.
- **Credentials are application settings, not environment variables.** An administrator configures
  the Holded API key, the Gravity Forms credentials and the booking SMTP mailbox under
  `/[locale]/bookings/settings`. They are stored AES-256-GCM encrypted, are write-only in the UI,
  and a test-connection action reports a failure category rather than the provider's message.
- **The envelope key is derived from `AUTH_SECRET`** (HKDF-SHA256 with a dedicated label), so it
  needs no variable of its own and stays outside the database it protects. Rotating `AUTH_SECRET`
  makes the stored credentials unreadable until they are resealed: export them, run
  `node scripts/reseal-booking-secrets.mjs` (its header lists the steps) and apply its SQL before the
  new secret is deployed. The same script moves a database encrypted with the former
  `BOOKING_SECRET_KEY` to the derived key.
- **Booking mail is a separate channel.** Operational notices are sent over the configured SMTP
  mailbox, independently of the account mail provider; commercial documents are delivered by Holded.

The lifecycle, the pricing rules and the delivery phases are specified in
[`specs/20260909-project-specification/spec.md`](specs/20260909-project-specification/spec.md).

## Bank movements and reconciliation

Holded is the sole bank-movement source. Bereius does not connect to Enable Banking or run a second
bank feed. An administrator selects an active, non-archived EUR treasury account under
`/[locale]/bookings/settings`; the selector reuses the existing encrypted Holded credential and
locks that account's import start date after synchronization begins. The current ingestion contract
accepts EUR only. No banking-specific environment variable, secret, container, port, or service is
introduced.

- **Manual read-only synchronization.** Saving an account does not enqueue an import. Only an
  authorized manual refresh requests a full retained-window scan, and the authenticated browser
  advances the durable run one page per request. Nothing schedules a new scan. Legacy scheduled and expiry-triggered runs remain in history but are not executed.
  Account-scoped provider identifiers and exact signed minor units make repeated pages idempotent.
- **Human reconciliation.** Exact estimate-number and amount matches create proposals only. A person
  must confirm or dismiss every proposal; synchronization never records a payment automatically.
  Opening an unclaimed EUR income offers awaiting-payment bookings within an inclusive **5%** of
  their agreed total to confirm, even without a reference. Selection runs the Holded work
  immediately, behind a progress dialog: convert the associated estimate to an invoice, replace its lines with a fixed **EUR 200
  non-VAT-subject deposit** and the **received remainder as advance, including 10% VAT**, approve,
  register the actual receipt and reconcile the movement against that collection. Holded then sends
  the invoice to the fiscal customer with active delegates in CC. The same request then reserves the
  dates in Google Calendar and sends the confirmation email. The booking stays unconfirmed until
  every step, including accepted invoice submission and the calendar event, succeeds. An interrupted
  or failed operation shows **Continue reconciliation** on the booking; it resumes from the last
  completed step. No automatic replay follows an unknown mutation outcome.
- **Bounded retention.** Unmatched, unprotected bank movements age out after 90 days once a complete
  exhausted scan has advanced the account's retention floor. Payment-linked movements and pending or
  confirmed reconciliation evidence and payment-operation claims remain protected, while old operational runs and incidents are
  pruned separately.
- **Outage recovery.** Existing movements remain visible when Holded is unavailable. Runs use leases,
  bounded exponential retries and durable progress. Neither a provider outage nor a completed scan
  expires unpaid bookings. Holded degradation does not make `/api/health` unhealthy.
- **Private observability.** Logs contain local run/account IDs, fixed codes, enums, counters and
  durations only. Credentials, provider IDs and cursors, dates, amounts, narratives, references,
  counterparties, response bodies and provider messages are redacted or excluded. The localized
  `/bank-movements` pages are authenticated, absent from the sitemap and marked `noindex`.

Each outgoing Holded HTTP attempt, including document sends, emits an info-level `holded_request`
event with a fixed endpoint template and caller, method, transport outcome, HTTP status and duration.
Query values, dynamic IDs, request/response bodies and raw exceptions never enter these events.
Cache hits produce no outgoing event; paginated reads produce one per HTTP page. A `response`
outcome reports receipt of HTTP, not document acceptance or successful JSON validation. These
traces identify Bereius callers, not external consumers that might share its Holded credential.

Deploy banking changes migration-first through the existing one-shot migrator, then start the new
application image. The additive schema remains compatible with the previous image. On an application
failure, redeploy compatible code without reversing the migration; correct schema defects with a new
forward migration. Restore a verified logical backup only for actual database recovery, following the
existing empty-target restore procedure.

The expiry-retirement change adds a forward-only migration. Verify that previously expired bookings
return to awaiting payment with their audit history intact, and that no payment or calendar event is
created. The new image must run with this migration; do not roll back to older booking code.
Verify an authorized banking refresh and its terminal status after rollout; opening the bank page or
saving its settings must not import movements. Validation evidence and outstanding Holded API budget
work are tracked in
[`specs/20261001-holded-api-budget/plan.md`](specs/20261001-holded-api-budget/plan.md).

Bank-backed invoice reconciliation adds a new forward-only migration. Preserve its operation records
and known Holded IDs through failures; rolling back application code does not undo fiscal writes.
See the [bank payment recovery runbook](docs/bank-payment-reconciliation.md) and
[current feature contract](specs/20261106-bank-booking-reconciliation/spec.md).

## Database, backups & health

- **Migrations**: versioned in `prisma/migrations/`; applied by the `migrate` service on deploy.
  Deployments create and gzip-verify a logical database backup before applying migrations.
- **Persistent data**: the named volume `pgdata`.
- **Backup / restore**: `pnpm db:backup:dev` creates a portable logical development dump and
  `pnpm db:restore:dev <file>` restores it. Other stacks require an explicit selection, for example
  `COMPOSE_FILE=docker-compose.prod.yml pnpm db:backup`. Restore deliberately refuses a non-empty
  database and runs transactionally, preventing mixed old/restored state.
- **Restore verification**: the weekly/manual `Verify Backup And Restore` workflow starts the
  production Compose database without publishing it, migrates it, creates a logical backup,
  recreates its volume, restores it, and verifies a sentinel record.
- **Healthcheck**: `GET /api/health` (used by the container healthcheck).

## Security and observability baseline

- The proxy adds a nonce-based CSP with `strict-dynamic`; locale pages render per request so Next.js
  can attach the nonce to framework scripts and styles. Standard security headers apply globally.
- Every proxied response carries `x-request-id`; server logs can create Pino child loggers with the
  same ID for correlation.
- The optional email sign-in endpoint includes a PostgreSQL-backed limit of five attempts per client
  and three per normalized email every 15 minutes, shared by all application replicas. Email keys
  are SHA-256 hashes, so the limiter does not retain addresses. The adapter rejects implicit user
  creation; the first application spec must still add tests for the chosen account lifecycle.
- Public endpoints and privileged actions must document threats, abuse controls, trust boundaries,
  and residual risk in their SpecKit feature specification.

## Convert this template into an application

1. Create the new repository from this template and change `name` in `package.json`.
2. Replace `fullstack-webapp-template` in `.env.example` with the application's stable
   `PROJECT_NAME`. Keep it suitable for Docker names and PostgreSQL identifiers.
3. Set the real domain, identity, and deployment target through GitHub Variables: `PROJECT_NAME`,
  `BRAND_COLOR`, `SUPPORT_EMAIL`, `APP_DOMAIN`, `DEPLOY_BASE_DIR`, and `RUNNER_NAME`; optionally
  configure `LOG_LEVEL`. Set `TRUST_PROXY_HEADERS=true` only after enforcing the exclusive
  Cloudflare ingress contract above.
4. Create `POSTGRES_PASSWORD`, `AUTH_SECRET`, and `MAIL_API_KEY` as GitHub Secrets. For Mailjet also
  create `MAIL_API_SECRET`. Configure `MAIL_ENABLED`, `MAIL_PROVIDER`, and `MAIL_FROM` as GitHub
  Variables after verifying the sender and the login/signup lifecycle tests. Add the optional
  `MAIL_LOGO_URL` Variable only for a shared absolute HTTPS email asset.
5. Confirm the `traefik_network` exists on the target host and that the named ARM64 runner is online.
6. Adapt locales, message catalogs, Auth.js providers, Prisma models, resource limits, retention,
   availability, and monitoring to the derived application's requirements.
7. Push the initial `main` to `origin`, then start the first real feature through SpecKit. Feature
  directories use `YYYYMMDD-english-feature-name`; use a distinct concise English suffix for each
  feature created on the same date. The template itself intentionally has no product-specific
  `specs/` directory.
8. Before production, run the CI gate, the backup/restore verification workflow, and a deployment
   healthcheck against the actual target environment.

## Account Profile Behavior

- Protected localized routes:
  - `/account`
  - `/es/account`
  - `/ca/account`
- Signed-out access to those routes redirects to the matching localized login page with a validated
  account callback destination.
- Profile updates are limited to one mutable field: `name`.
- Name validation rules:
  - Required after trim.
  - Maximum 80 characters.
  - Letters, spaces, apostrophes, and hyphens only.
- Immutable fields on the profile page:
  - `email` is read-only and cannot be changed through profile updates.
  - `image` can be rendered but is not mutable from this flow.
- Authenticated navigation adds an Account entry in the user controls while preserving logout,
  language selection, and theme switching.

## VPS migration

Portable by design: install Docker on the target, copy the repository + compose files, recreate the
environment variables/secrets (no `.env` to copy because they are injected at runtime), restore the DB
backup/volume, create the networks, run Compose, and repoint DNS / the Cloudflare Tunnel.
