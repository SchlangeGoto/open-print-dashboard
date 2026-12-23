# TODO

Last updated: 2026-12-23.

Open items only. Hosted/multi-tenancy and billing work live in the private
`open-print-dashboard-hosted` and `opd-cloud` repos.

## Mobile

- **M-10** — Wrap `Haptics.notificationAsync(...)` calls in
  `mobile/src/app/(app)/(tabs)/scan.tsx` in `try/catch` (matching
  `scan-confirm.tsx` and `spool/[id].tsx`) so devices without haptics cannot
  trigger unhandled promise rejections.
- **M-11** — Set `"recordAudioAndroid": false` on the `expo-camera` plugin in
  `mobile/app.json` so Android builds do not request the unused `RECORD_AUDIO`
  permission.
- **M-12** — Remove unused `react-native-reanimated` and
  `react-native-worklets` dependencies from `mobile/package.json` (not imported
  anywhere in `mobile/src/`) to trim native build size and EAS compile time.

## Frontend

- **F-01** — Unify remaining web branding strings ("Open Print" / "Open Print
  Dashboard") to `OpenPrintDash` in `frontend/app/layout.tsx`,
  `frontend/app/manifest.ts`, `frontend/app/setup/page.tsx`,
  `frontend/components/layout/AuthLayout.tsx`, and
  `frontend/components/layout/AppSidebar.tsx`.
- **F-02** — Scope `<defs>` gradient IDs in
  `frontend/components/ui/SpoolIndicator.tsx` with `useId()` instead of only
  the hex color so multiple spools of the same color do not emit duplicate DOM
  IDs.
- **F-03** — Remove the unused `onActivate` prop and `handleActivate` handler
  in `frontend/components/modals/SpoolModal.tsx`.
- **F-04** — Avoid mounting a nested `SpoolModal` while `FilamentModal` is open
  in `frontend/components/modals/FilamentModal.tsx` (close or transition cleanly
  between dialogs).
- **F-05** — Allow overriding port `3210` via `PLAYWRIGHT_PORT` in
  `frontend/playwright.config.ts` so parallel worktrees do not collide on
  Playwright runs.

## Backend

- **B-01** — Remove `set -x` (or mask credentials before tracing) in
  `backend/scripts/test.sh` and `backend/scripts/prestart.sh` so `DATABASE_URL`
  and `TEST_DATABASE_URL` passwords are never echoed into logs.
- **B-02** — Clean up the dead `update_dict.get("printer_id", ...)` branch in
  `PUT /spools/{id}` (`backend/app/api/routes/spools.py`), since `SpoolUpdate`
  no longer accepts `printer_id`.
