# Releasing OpenPrintDash

This is the full checklist for publishing a release. Production releases use
plain semver tags such as `v0.2.0` (no pre-release suffix). Pre-release tags
are not promoted to `latest` and are not deployed automatically.

## 1. Choose the version

Pick the next `X.Y.Z` version. Use a minor bump for new features, a patch bump
for fixes only, and a major bump for breaking changes. Look at what changed
since the last tag before writing the notes:

```bash
git fetch --tags origin
git log --oneline v0.2.0..origin/main
```

The last release notes are in `docs/release-notes/`. Each note links to a
compare page for the complete commit list.

## 2. Prepare the release on a branch

`main` is protected, so release prep goes through a pull request:

```bash
git switch main
git pull --ff-only origin main
git switch -c chore/release-X.Y.Z
```

### Update the mobile app version

Set `expo.version` in `mobile/app.json` to `X.Y.Z`:

```json
"version": "X.Y.Z"
```

`Release Android` fails if the tag does not match `expo.version`. EAS
`autoIncrement` only changes build numbers, not the user-facing version.

For consistency, update the demo-mode update status strings in
`frontend/lib/demo-api.ts` to the same version. CI does not require this, but
the demo's Settings → Updates card otherwise shows an older version.

### Write the release notes

Add `docs/release-notes/vX.Y.Z.md` following
[`docs/release-notes/README.md`](release-notes/README.md). Keep it to roughly
one screen:

- a two-sentence summary,
- 3–6 user-facing highlights,
- only fixes a user can notice,
- upgrade steps (for example `IMAGE_TAG` and `APP_VERSION`, migrations, APK),
- a compare link at the bottom:
  `https://github.com/SchlangeGoto/open-print-dashboard/compare/vPREVIOUS...vX.Y.Z`.

Both release workflows require this file to exist and be non-empty on
`origin/main` before the tag is pushed. `Release Android` uses it verbatim as
the GitHub Release body, so do not rely on GitHub's generated changelog.

### Check the commit

Run the relevant checks before committing. At minimum for release-only edits:

```bash
pre-commit run --files mobile/app.json frontend/lib/demo-api.ts docs/release-notes/vX.Y.Z.md
python -m json.tool mobile/app.json >/dev/null
```

If the release includes other changes, run the checks for those areas as
described in [`docs/CI.md`](CI.md). Commit with a conventional message (see
[`docs/CONVENTIONS.md`](CONVENTIONS.md)):

```bash
git add mobile/app.json frontend/lib/demo-api.ts docs/release-notes/vX.Y.Z.md
git commit -m "chore(release): X.Y.Z"
git push -u origin chore/release-X.Y.Z
```

Open a PR with `gh pr create`, wait for the required checks to pass, and merge
it into `main`. Delete the release branch when done.

## 3. Tag the current `main` tip

After the PR is merged, sync `main` locally and confirm the commit:

```bash
git switch main
git pull --ff-only origin main
git rev-parse HEAD origin/main
```

Tag the `main` tip and push the tag:

```bash
git tag vX.Y.Z
git push origin vX.Y.Z
```

Tag from the current `origin/main` tip. If `main` advances before the release
guard runs, the images and APK can still publish, but `latest` will not move
and automatic deployment is skipped. Do not reuse or move a tag after images
or an APK have been published.

## 4. Watch the release workflows

The tag push triggers two workflows:

- **`Release Containers`** builds and publishes multi-arch images to GHCR:
  `backend`, `frontend`, `site`, `demo`, and `updater` as `X.Y.Z`, `X.Y`, and
  short-SHA tags. It then promotes `latest` only when the tag is a plain
  semver tag, is the newest semver tag merged into `main`, and was the
  `main` tip when the guard ran.
- **`Release Android`** verifies the tag is on `main` and the release notes
  exist on `main`, builds a signed APK with EAS using the `preview` profile,
  and attaches `openprint-dashboard-vX.Y.Z.apk` to the GitHub Release. The EAS
  queue often takes 15–20+ minutes.

List the runs and watch them:

```bash
gh run list --repo SchlangeGoto/open-print-dashboard --limit 10
gh run watch <run-id> --repo SchlangeGoto/open-print-dashboard --exit-status
```

`Release Containers` may call the reusable `Deploy` workflow as its final job,
but dashboard and site deployment only run when the corresponding `DEPLOY_*`
variables and secrets are enabled. If they are enabled, a manual deploy or
rollback uses `gh workflow run deploy.yml -f tag=vX.Y.Z`; back up the database
first because migrations are not reversed by redeploying an older image. If
they are disabled, update servers manually as described in
[`docs/DEPLOYMENT.md`](DEPLOYMENT.md).

## 5. Verify the release

```bash
gh release view vX.Y.Z --repo SchlangeGoto/open-print-dashboard
```

Check that:

- the release notes from `docs/release-notes/vX.Y.Z.md` are the release body,
- `openprint-dashboard-vX.Y.Z.apk` is attached,
- the GHCR images `ghcr.io/schlangegoto/open-print-dashboard/{backend,frontend,site,demo,updater}:X.Y.Z`
  exist,
- `latest` moved for `X.Y.Z` (check the `latest` job output).

## Quick checklist

- [ ] Next `X.Y.Z` version chosen
- [ ] `mobile/app.json` `expo.version` updated
- [ ] `docs/release-notes/vX.Y.Z.md` added with compare link
- [ ] PR merged to `main` with required checks green
- [ ] `main` synced and tag pushed from the current `main` tip
- [ ] `Release Containers` and `Release Android` succeeded
- [ ] GitHub Release has the notes and `openprint-dashboard-vX.Y.Z.apk`
- [ ] Existing installs upgraded as needed

## If a workflow fails

- **Tag not on `main`:** tag the release from `origin/main`, not a feature
  branch.
- **Missing release notes:** add `docs/release-notes/vX.Y.Z.md` on `main`,
  then rerun the failed workflow. `Release Android` refuses to publish without
  it.
- **Android version mismatch:** update `expo.version` in `mobile/app.json` to
  `X.Y.Z`, merge it to `main`, and tag the new `main` tip. If the earlier tag
  was pushed but nothing was published, delete it locally and remotely, then
  push it again from the new `main` tip.
- **`latest` did not move:** check the `latest` job log. The tag must be a
  plain `vX.Y.Z` release, the newest semver tag on `main`, and the `main` tip
  when the guard ran. Images are still published under `X.Y.Z`.
- **EAS setup error:** confirm `EXPO_TOKEN`, the EAS project ID, and the
  Android keystore are configured as described in
  [`docs/DEPLOYMENT.md`](DEPLOYMENT.md#mobile-releases-eas).

## References

- Workflow behavior and gates: [`docs/CI.md`](CI.md)
- Deployment, installers, updates, and Android/EAS setup:
  [`docs/DEPLOYMENT.md`](DEPLOYMENT.md)
- Release note format: [`docs/release-notes/README.md`](release-notes/README.md)
- Workflow definitions:
  [`.github/workflows/release-containers.yml`](../.github/workflows/release-containers.yml),
  [`.github/workflows/release-android.yml`](../.github/workflows/release-android.yml)
