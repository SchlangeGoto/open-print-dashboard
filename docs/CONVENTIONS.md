# Repository conventions

These rules apply to the OpenPrintDash repositories:

- `open-print-dashboard` — public self-hosted edition (AGPL-3.0, no CLA)
- `open-print-dashboard-hosted` — hosted multi-tenant edition (AGPL-3.0, no CLA)
- `opd-cloud` — private control plane (proprietary, internal)

They cover commits, branches, pull requests, issues, reviews, and AI/agent
contributions. Repository-specific commands, licensing, layout, and boundaries
live in each repository's `CONTRIBUTING.md` and `AGENTS.md`.

The rules follow [Conventional Commits 1.0.0](https://www.conventionalcommits.org/en/v1.0.0/)
and standard GitHub contribution conventions. The `PR Conventions` workflow
validates the pull request title, branch name (automation branches are
exempt), and every commit subject with `scripts/check-conventions.py`.
Pre-commit runs the same commit-message check locally in repositories that use
it. Everything else is enforced through the templates and review.

If this document and branch protection disagree, branch protection wins. Update
this document in the same pull request that changes the rule.

## 1. Commit messages

Format:

```text
<type>(<scope>): <summary>

<body>

<footers>
```

### Type

Use one of these lowercase types:

| Type | Use for |
| --- | --- |
| `feat` | A new user-visible capability or behavior |
| `fix` | A bug fix |
| `docs` | Documentation only |
| `style` | Formatting or whitespace only, no behavior change |
| `refactor` | Code restructuring with no behavior change |
| `perf` | A performance improvement |
| `test` | Adding or fixing tests only |
| `build` | Dependencies, packaging, build config, Dockerfiles |
| `ci` | GitHub Actions and CI configuration |
| `chore` | Maintenance, TODO/backlog, releases, tooling |
| `revert` | Reverting an earlier commit |

Rules:

- `feat` and `fix` are the types that map to SemVer minor and patch bumps.
- Keep refactors and behavior changes in separate commits. If a commit changes
  behavior, it is `feat` or `fix`, not `refactor`.
- Dependency updates use `build(deps): ...` or `build(deps-dev): ...`.
- Release preparation uses `chore(release): X.Y.Z` and follows
  `docs/RELEASING.md` where that file exists.

### Scope

- Optional, lowercase noun in parentheses: `feat(auth): ...`, `fix(mobile): ...`.
- Keep it short and use the area that owns the change, not a file name or issue
  number. Omit the scope for repo-wide changes.
- Common scopes: `backend`, `api`, `auth`, `security`, `frontend`, `mobile`,
  `site`, `web`, `demo`, `admin`, `account`, `billing`, `provisioning`,
  `tenants`, `invites`, `ops`, `observability`, `updater`, `installer`,
  `deploy`, `ci`, `docs`, `deps`, `release`, `tests`, plus product areas such
  as `spools`, `filaments`, `prints`, and `accounting`.

### Summary

- Imperative mood, present tense: `add`, `fix`, `remove`, not `added`,
  `fixes`, or `adding`.
- Lowercase first letter unless the first word is a proper noun (`GitHub`,
  `Expo`, `SQLite`).
- No trailing period. Aim for 72 characters or fewer for the whole first line.
- Be specific: `fix(auth): reject expired refresh tokens`, not `fix stuff`.
- Do not put issue numbers in the summary; reference them in the body or a
  footer.

Good examples:

```text
feat(auth): add self-hosted QR pairing with expiry and revocation
fix(accounting): claim recorded slots individually and record gaps
docs(todo): trim backlog to open items
chore(release): 0.2.1
build(deps): bump setup-node from 7.1.0 to 7.2.0
```

Bad examples:

```text
feat: Added QR code.            # past tense, trailing period
fix: stuff                      # too vague
update files                    # missing type
Feat(Auth): QR pairing          # uppercase type/scope
feat(auth) add QR pairing       # missing colon
```

### Body and footers

- Leave one blank line between the summary and body.
- The body explains what changed and why; it should not repeat the summary. Wrap
  at 72 characters. Bullet lists are fine.
- Footers go after another blank line:
  - `Closes #123` or `Refs #123` for issue links.
  - `BREAKING CHANGE: <what changed and how to migrate>`.
  - `Co-authored-by: Name <email>` when applicable.
- Breaking changes must also use `!` before the colon, for example
  `feat(api)!: remove the legacy spool endpoint`, and include a
  `BREAKING CHANGE:` footer.

### Merge, revert, and granularity rules

- One logical change per commit. Each commit should build, lint, and pass its
  relevant tests. Squash `fixup!`/`squash!` commits before marking a PR ready.
- GitHub merge commits (`Merge pull request ...`) and branch-sync merge commits
  (`Merge branch 'main' into ...`) are allowed; the validator skips subjects
  starting with `Merge `. Do not use merge commits to combine unrelated work.
- Reverts use `revert: <summary>` and a `Refs: <sha>` footer. Git's default
  `Revert "<summary>"` subject is also accepted.
- Never commit `.env` files, credentials, tokens, API keys, printer access
  codes, real serial numbers, personal data, caches, `node_modules`, virtual
  environments, build output, or generated files that are ignored. Check
  `git status` before committing.
- Commit messages and code comments are in English.

## 2. Branches

- `main` is protected. Every change goes through a pull request; do not push
  directly to `main` or force-push any shared branch.
- Create a task branch from an up-to-date `main` (or from the parent branch for
  a stacked PR):

  ```bash
  git fetch origin
  git switch -c docs/contribution-conventions origin/main
  ```

- Branch names use the same types as commits: `<type>/<short-slug>`, for
  example `feat/qr-pairing`, `fix/mobile-branding`, `docs/contributing-rules`,
  `chore/release-0.2.1`, `test/hosted-web-e2e`.
- Use lowercase letters, digits, hyphens, and dots only. No spaces, underscores,
  personal names, or dates. Keep the slug short and descriptive.
- One branch per pull request. Delete the branch after merge and never reuse a
  merged branch.
- Automation namespaces are exempt from the branch naming check:
  `dependabot/*`, `renovate/*`, `t3/*`, `t3-fleet-work/*`. Branches opened by
  `dependabot[bot]`, `renovate[bot]`, or `github-actions[bot]` are exempt too.
- Stacked branches are based on the parent PR branch, not `main`. State the
  parent in the PR body (`Stacked on #N (branch)`) and retarget the PR after the
  parent merges.

## 3. Pull requests

### When and what

- Open a pull request for every change to `main`, including documentation and
  release prep. Do not commit directly to `main`.
- One concern per pull request. Do not mix a feature, a refactor, a dependency
  bump, and unrelated formatting. Split work into stacked PRs instead.
- Keep PRs small: aim for under 400 changed lines (excluding lockfiles and
  generated files), and review quality drops sharply above roughly 1,000 lines.
  Split or justify larger PRs in the body.
- These PR types have specific expectations:

| PR type | Expectation |
| --- | --- |
| `feat` | Tests for new behavior, docs and `.env.example` updated, API changes reflected in all clients |
| `fix` | Regression test when feasible, root cause explained in `## Problem` |
| `docs` | Documentation only, check links, commands, and paths |
| `refactor` / `perf` | State explicitly that behavior is unchanged; include tests or benchmarks that prove it |
| `test` | Test-only change; no production behavior change |
| `build` | Dependency bump isolated from code changes; lockfile and manifest together; green CI; open a separate fix if the bump breaks code |
| `ci` | Workflow change passes actionlint/zizmor and does not widen permissions |
| `chore` | Release prep follows `docs/RELEASING.md`; TODO/backlog edits keep only open items |
| breaking change | `!` in title, `BREAKING CHANGE:` explanation, migration and rollback steps in body |

- Drafts are for incomplete work. Mark a PR ready only when local checks pass,
  tests/docs/migrations are included, and the branch is current with `main`.
- Automated PRs (Dependabot, Renovate, the hosted `chore/sync-upstream` sync PR)
  keep their generated titles, branches, and bodies. They still need green CI
  and review; fix semantic conflicts in a separate commit or PR, not by editing
  generated lockfiles by hand.

### Title

The PR title uses the same format as a commit summary:

```text
<type>(<scope>): <summary>
```

- Machine-checked by `PR Conventions`. The same type, scope, and summary rules
  as commits apply.
- No `[WIP]`, `WIP:`, issue numbers, or trailing period. Use draft PRs instead
  of WIP markers.
- The title is reused as the squash message if a single-commit PR is squashed,
  so it must stand on its own.

### Body

Use `.github/PULL_REQUEST_TEMPLATE.md` and keep these headings in this order.
The template is pre-filled by GitHub; delete only sections that truly do not
apply, but `## Problem`, `## What changed`, and `## Verification` are required.

- `## Problem` — what is broken or missing and why it matters. Link the issue
  or TODO item if one exists.
- `## What changed` — factual bullets of the changes, key files or decisions.
  For stacked PRs include `Stacked on #N (branch)`.
- `## Verification` — the exact commands run and their results, tests added or
  updated, and anything not tested. For UI changes attach redacted before/after
  screenshots or a short recording; a refactor can state that it has no
  user-visible effect.
- `## Risk and rollback` — what could break, migration or deploy impact, and
  how to revert.
- `## Related` — `Closes #N`, `Refs #N`, follow-up issues, or links.
- Checklist — check a box only when it is true. Do not claim checks you did not
  run.

If an AI agent produced most of the change, end the body with
`Created with <model> in <tool>.` The human or agent opening the PR is
responsible for the claims in the body.

### Stacked PRs

- Open the bottom PR against `main`; open each upper PR against the branch
  below it.
- Merge bottom-up. After a lower PR merges, rebase or retarget the remaining
  PRs onto `main` and re-run checks.
- Do not merge an upper PR while its base is open. Do not squash the bottom of
  a stack unless the remaining PRs are rebased onto `main` afterwards.

### Review, approval, and merge

- Deterministic CI is the gate: all required checks must pass. CodeRabbit and
  local reviews are advisory.
- Review the diff, not only the summary. Request a second look when a PR touches
  auth, secrets, migrations, billing, Docker/Compose, or deployment.
- Resolve blocker and high findings (or record why they are not applicable)
  before merge. Do not merge with unresolved review threads.
- Merging is a maintainer decision. Agents and contributors must not merge
  without explicit maintainer approval, and a PR is only ready to merge when
  reviewers and CodeRabbit have stopped finding actionable issues.
- Use a merge commit by default so the conventional commit history is
  preserved. A single-commit PR may be squashed when the PR title is the final
  conventional message; never squash a stacked PR bottom without rebasing the
  rest. Delete the branch after merge.
- Update `TODO.md` and release notes in the same PR when the change completes a
  tracked item or needs a user-facing release note.

## 4. Issues

- Use the GitHub issue forms. Blank issues are disabled. Search open and closed
  issues before opening a new one.
- One bug, feature request, or documentation request per issue. Do not combine
  unrelated asks.
- Titles use the template prefix and a concise summary:
  - `[bug]: <summary>` for bug reports
  - `[feature]: <summary>` for feature requests
  - `[docs]: <summary>` for documentation issues
- Keep the prefix lowercase and matching the template. No trailing period in
  the title.
- Bug reports must include:
  - what happened and what you expected,
  - numbered reproduction steps,
  - the affected area,
  - version or commit,
  - deployment type (self-hosted, managed, or not sure) and environment (OS,
    browser, Docker version, printer model — only what applies),
  - relevant logs or screenshots with secrets removed.
- Feature requests must include the problem or use case first, then the
  proposed solution, alternatives considered, and the affected area. A
  solution without a problem statement is not actionable.
- Documentation issues include the wrong or missing content, its location
  (file path or URL), and a suggested correction if known.
- Never include `.env` values, tokens, API keys, printer access codes, real
  serial numbers, customer/tenant data, or personal information in an issue,
  log, or screenshot. Redact before posting.
- Report security vulnerabilities privately as described in `SECURITY.md`; do
  not open a public issue.
- Label and triage rules:
  - Issue forms apply `bug`, `enhancement`, or `documentation`.
  - Maintainers add `duplicate`, `invalid`, `question`, `help wanted`,
    `good first issue`, or `wontfix` when applicable and close with a reason.
  - Dependabot uses `dependencies` and ecosystem labels on PRs.
  - Do not create new labels ad hoc; update this document first if a new label
    is needed.
- Close issues by PR with `Closes #N` in the PR body. A "me too" comment must
  include the missing environment details and reproduction steps; it is not a
  substitute for a complete report.
- Issues and comments are in English and stay on topic.

## 5. Reviews, licensing, and AI/agent contributions

- Review rules and the required review output format live in
  `.github/REVIEW.md`. Findings use severity `blocker` / `high` / `medium` /
  `low` with `file:line`, the failure scenario, and a concrete fix.
- License and contribution terms are repo-specific and live in
  `CONTRIBUTING.md` and the license file:
  - `open-print-dashboard`: AGPL-3.0, inbound = outbound. Submitting a pull
    request licenses the contribution under AGPL-3.0; no CLA, copyright
    assignment, or sign-off is required.
  - `open-print-dashboard-hosted`: AGPL-3.0, inbound = outbound, no CLA.
    Contributions stay AGPL-3.0. If the GitHub repository is not public, the
    hosted service must still offer users the Corresponding Source of the
    AGPL-covered version as required by AGPL-3.0 §13.
  - `opd-cloud`: private proprietary control plane; do not copy AGPL code from
    the dashboard repositories into it (see `docs/ARCHITECTURE.md`).
- AI-assisted and agent-written contributions follow the same rules as human
  contributions. In addition:
  - The person or account opening the PR is responsible for the code, tests,
    and every claim in the PR body, and must be able to explain every change.
  - Do not submit unreviewed generated code or flood the repository with many
    generated PRs at once.
  - Do not invent verification results. Run the commands or state what was not
    verified.
  - Follow the repository's `AGENTS.md` for permissions and fleet rules; in
    `opd-cloud`, fleet workers leave changes in the working tree and the node
    agent performs commit, push, and PR steps.
  - Agents do not merge, approve, or force-push shared branches without explicit
    maintainer approval.
  - Disclose substantial agent authorship with the final PR body line
    `Created with <model> in <tool>.`

## 6. Local checks

Run the repository's documented gate before opening or updating a PR:

- `open-print-dashboard` / `open-print-dashboard-hosted`: commands in
  `CONTRIBUTING.md`, plus `pre-commit run --files ...` (the commit-msg hook
  checks commit messages).
- `opd-cloud`: `./scripts/check`.

Validate conventions locally:

```bash
# Check a commit message file (used by the pre-commit commit-msg hook)
python3 scripts/check-conventions.py commit-msg .git/COMMIT_EDITMSG

# Check a PR title, branch, and commit subjects (one per line)
python3 scripts/check-conventions.py pr \
  --title "docs(contributing): add shared conventions" \
  --branch "docs/contribution-conventions" \
  --subjects-file /tmp/commit-subjects.txt
```

The workflow file is `.github/workflows/pr-conventions.yml`. Changes to these
rules, the templates, and `scripts/check-conventions.py` belong in the same PR
and should be copied to all three repositories.
