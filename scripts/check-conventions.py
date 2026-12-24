#!/usr/bin/env python3
"""Validate commit, branch, and pull request title conventions.

See docs/CONVENTIONS.md for the rules. Used by the pre-commit commit-msg hook
and by the PR Conventions GitHub Actions workflow.
"""

from __future__ import annotations

import argparse
import re
import sys
from pathlib import Path

TYPES = "feat|fix|docs|style|refactor|perf|test|build|ci|chore|revert"
SUBJECT_RE = re.compile(rf"^(?:{TYPES})(?:\([a-z0-9][a-z0-9._/-]*\))?!?: \S.*$")
BRANCH_RE = re.compile(rf"^(?:{TYPES})/[a-z0-9][a-z0-9.-]*$")

AUTOMATION_AUTHORS = {"dependabot[bot]", "renovate[bot]", "github-actions[bot]"}
AUTOMATION_BRANCH_PREFIXES = (
    "dependabot/",
    "renovate/",
    "t3/",
    "t3-fleet-work/",
)

LOCAL_AUTO_PREFIXES = ("Merge ", 'Revert "', "fixup! ", "squash! ")
PR_COMMIT_AUTO_PREFIXES = ("Merge ", 'Revert "')

SUBJECT_HELP = (
    "Use `<type>(<scope>): <summary>` with type one of "
    f"{TYPES} (scope optional, `!` before `:` for breaking changes)."
)


def subject_is_valid(subject: str, auto_prefixes: tuple[str, ...]) -> bool:
    text = subject.strip()
    if not text:
        return False
    if auto_prefixes and text.startswith(auto_prefixes):
        return True
    return bool(SUBJECT_RE.match(text))


def branch_is_valid(branch: str, author: str) -> bool:
    if author in AUTOMATION_AUTHORS:
        return True
    if branch.startswith(AUTOMATION_BRANCH_PREFIXES):
        return True
    return bool(BRANCH_RE.match(branch))


def check_commit_msg(path: Path) -> list[str]:
    errors: list[str] = []
    try:
        lines = path.read_text(encoding="utf-8").splitlines()
    except OSError as exc:
        return [f"cannot read commit message file {path}: {exc}"]

    subject = ""
    for line in lines:
        stripped = line.strip()
        if not stripped or stripped.startswith("#"):
            continue
        subject = stripped
        break

    if not subject:
        return [f"{path} contains no commit message"]
    if not subject_is_valid(subject, LOCAL_AUTO_PREFIXES):
        errors.append(
            f"invalid commit subject: {subject!r}\n{SUBJECT_HELP}\n"
            "See docs/CONVENTIONS.md#1-commit-messages."
        )
    return errors


def check_pr(
    title: str,
    branch: str,
    author: str,
    subjects_file: Path | None,
) -> list[str]:
    errors: list[str] = []

    if not subject_is_valid(title, ()):
        errors.append(
            f"invalid PR title: {title!r}\n{SUBJECT_HELP}\n"
            "See docs/CONVENTIONS.md#3-pull-requests."
        )

    if not branch_is_valid(branch, author):
        errors.append(
            f"invalid branch name: {branch!r}\n"
            "Use `<type>/<short-slug>` with lowercase letters, digits, hyphens, "
            "and dots, for example `feat/qr-pairing` or `docs/contributing-rules`.\n"
            "See docs/CONVENTIONS.md#2-branches."
        )

    if subjects_file is not None:
        try:
            subjects = subjects_file.read_text(encoding="utf-8").splitlines()
        except OSError as exc:
            errors.append(f"cannot read subjects file {subjects_file}: {exc}")
            subjects = []

        for index, subject in enumerate(subjects, start=1):
            subject = subject.strip()
            if not subject:
                continue
            if not subject_is_valid(subject, PR_COMMIT_AUTO_PREFIXES):
                errors.append(
                    f"commit {index} has an invalid subject: {subject!r}\n"
                    f"{SUBJECT_HELP}\n"
                    "Rewrite it before marking the PR ready. "
                    "See docs/CONVENTIONS.md#1-commit-messages."
                )

    return errors


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    subparsers = parser.add_subparsers(dest="command", required=True)

    commit_parser = subparsers.add_parser(
        "commit-msg", help="validate a commit message file"
    )
    commit_parser.add_argument("file", type=Path)

    pr_parser = subparsers.add_parser("pr", help="validate PR title, branch and commits")
    pr_parser.add_argument("--title", required=True)
    pr_parser.add_argument("--branch", required=True)
    pr_parser.add_argument("--author", default="")
    pr_parser.add_argument("--subjects-file", type=Path, default=None)

    args = parser.parse_args(argv)

    if args.command == "commit-msg":
        errors = check_commit_msg(args.file)
    else:
        errors = check_pr(args.title, args.branch, args.author, args.subjects_file)

    if errors:
        for error in errors:
            sys.stderr.write(f"{error}\n")
        return 1

    sys.stdout.write("Conventions OK.\n")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
