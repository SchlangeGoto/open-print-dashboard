<!--
Title: `<type>(<scope>): <summary>` (Conventional Commits). Use `!` and a
`BREAKING CHANGE:` note for breaking changes.
Keep `## Problem`, `## What changed`, and `## Verification`; delete only
sections that truly do not apply. See docs/CONVENTIONS.md.
-->

## Problem

<!-- What is broken or missing, and why does it matter? Link the issue or TODO item if one exists. -->

## What changed

<!-- Bullet list of the actual changes. Mention key files or decisions.
     For a stacked PR add: Stacked on #N (branch). -->

## Verification

<!-- Exact commands you ran and their results. State anything you did not test.
     For UI changes add before/after screenshots with secrets/personal data removed. -->

```text
# commands and results
```

- [ ] Backend, from `backend/`: `uv run bash scripts/lint.sh` and `uv run bash scripts/test.sh`
- [ ] Frontend, from `frontend/`: `npm run lint`, `npm run typecheck`, `npm run build`
- [ ] Mobile, from `mobile/`: `npm run lint`, `npm run typecheck`
- [ ] Site, from `site/`: `npm run lint`, `npx tsc --noEmit`, `npm run build`
- [ ] Added or updated tests
- [ ] Added an Alembic migration if models changed
- [ ] Updated `.env.example` / docs / `TODO.md` / release notes if needed
- [ ] Attached redacted screenshots for UI changes

## Risk and rollback

<!-- What could break, migration or deploy impact, and how to revert. -->

## Related

<!-- `Closes #123`, `Refs #123`, follow-ups, or other links.
     If an AI agent produced most of this change, end with: Created with <model> in <tool>. -->

## Checklist

- [ ] PR title follows Conventional Commits (`type(scope): summary`)
- [ ] One concern, focused diff; large work is split or justified above
- [ ] No secrets, tokens, access codes, serial numbers, or personal data
- [ ] I have read and accept [`CLA.md`](../CLA.md) (automation PRs exempt)

---

See [`CONTRIBUTING.md`](../CONTRIBUTING.md) and [`docs/CONVENTIONS.md`](../docs/CONVENTIONS.md).
Keep PRs small when possible: aim for under 400 changed lines and split larger
work into stacked PRs.
