# TODO

Last updated: 2026-12-20.

Open items only. Hosted/multi-tenancy and billing work live in the private
`open-print-dashboard-hosted` and `opd-cloud` repos.

## Mobile

- **M-04** — Responsive pass over every remaining web table, chart and dialog
  (no horizontal page scroll, no clipped actions) plus a mobile smoke test.
- **M-05** — Scan success accent flash: brief overlay in `theme.colors.accent`
  (~150–250 ms fade) after a successful filament scan, alongside the haptic;
  must not block the camera or replay on retries, and respect reduced motion.
- **M-06** — Optional scan success sound: Settings toggle (off by default) that
  plays a short chime on every successful filament scan for fast multi-box
  scanning.
- **M-07** — Fix in-app mobile branding: `BrandMark` uses a generic Ionicons
  `disc` and `BrandLockup`/headers say "Open Print"; use the spool mark and
  unify the name to OpenPrintDash.
- **M-08** — Connect the phone app to the demo via the normal server URL flow
  (no extra demo button). Needs a real API surface for the demo; the current
  `demo.openprintdash.app` is a frontend-only in-browser mock with no
  `/api/v1` backend.
- **M-09** — Self-hosted QR pairing: dashboard Settings generates a short-lived
  QR (server URL + one-time token); the phone scans it to configure the server
  and sign in. Include expiry, revocation and audit logging.
- **M-10** — Verify hosted mobile login end to end: subscribe, accept the owner
  invite and set a password on the web, then sign in on the phone in Cloud mode
  and confirm tenant selection and data work. Document the remaining production
  config (Stripe, SMTP, DNS, secrets).

## Backend / filament accounting

- **P-08 (remainder)** — Slots that were never recorded still go to the
  abandonment window instead of being charged to a tray loaded later. Deleted
  recorded rolls already charge the surviving recorded rolls (#104).
- **P-09** — Two untagged rolls in one printer cannot both resolve, so the
  second slot is unclaimed. Deferred: needs a separate printer/tray association
  instead of overloading `printer_id`. Workaround: use tagged AMS spools for
  multi-slot prints.

## Dashboard polish

- **A-03 (remaining)** — Crossfade skeleton → content instead of a hard swap;
  confirm charts grow from the baseline on range/data changes.
- **A-04 (remaining)** — Page-enter transition on dashboard routes, animated
  sidebar active pill, and spool/filament load and save transitions. Dialogs
  and menus already animate.
- **A-05** — Short visual confirmation for spool scan success, activate/unload
  and filament save instead of only a toast; error states shake/fade once,
  never loop.

**Motion acceptance:** animate only transform/opacity, no layout shift, 60 fps
on a mid-range laptop, full `prefers-reduced-motion` support, and a Playwright
check that the spool page renders final values after the animation.
