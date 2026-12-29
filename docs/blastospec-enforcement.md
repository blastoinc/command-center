# BlastoSpec enforcement

BlastoSpec files use the `.blastospec` extension by default. The checks also read older `.json` spec files.

`python3 scripts/blastospec_coverage.py` runs these checks:

1. `coverage_check`: scans API routes, CLI commands and screens in the code and reports any that the repo's BlastoSpec does not list.
2. `require_spec`: reports a repo with no BlastoSpec file, or a CLAUDE.md or AGENTS.md that does not point at it.
3. `cross_repo`: reports an endpoint this repo's BlastoSpec consumes when the service that serves it does not list that endpoint. It needs sibling checkouts: pass `--repos DIR` or set `BLASTOSPEC_REPOS_DIR`.
4. `scheduled_review`: the same drift scan, used by the daily Core spec review (`scripts/blastospec_review.py`). When it is not off and drift is found, the review opens a pull request with `docs/blastospec-drift.md`. It never merges.
5. `pr_reminder`: reports a missing pull request template, or one that does not ask whether the BlastoSpec was updated.

Each check is `off`, `warn` or `required`. A `warn` check prints its findings and passes. A `required` check fails when it finds a gap. A check that is missing from the settings file is `warn`.

This repository sets `coverage_check` and `require_spec` to `required`, so a pull request that adds an unlisted route, removes the BlastoSpec or drops the pointer to it fails. The other checks are `warn`.

## Check the format

The workflow also runs `node scripts/contracts.mjs check spec/service.blastospec`, which fails if the service spec does not follow the version 5 format. `scripts/contracts.mjs` is an unchanged copy of `spec/contracts.mjs` in `blastoinc/blasto`. Change it there first.

Scripts and tests read the values of some rules, such as `Roles: owner, admin.` Keep a label, a colon and commas between the values.

`spec/i18n.blastospec` holds language settings. It is not a service, so this check does not read it. `scripts/validate-repo.mjs` checks it.

## Blasto routes

The scan reads `.blasto` files without their comments and top-level `test(...)` assertions, so a commented-out route does not count. Some files match a path after the host removes its prefix. `BLASTO_MOUNTS` in `scripts/blastospec_coverage.py` lists them, so `/home` in `web/blasto/plane.blasto` is checked as `/api/home`. Add a file there when it starts matching paths without their prefix.

The scan does not see routes that are built from path segments, such as `POST /api/bots/:botId/action`. Add those to the BlastoSpec by hand. It also compares paths only, not methods.

`python3 scripts/test_blastospec_coverage.py` tests the scan. The workflow runs it before the check.

## Settings

The repository setting is `blastospec.enforcement.json` in the repo root. It is committed, so it works the same on GitHub, Bitbucket and Origin.

```json
{
  "coverage_check": "required",
  "require_spec": "required",
  "cross_repo": "warn",
  "scheduled_review": "warn",
  "pr_reminder": "warn"
}
```

A repository variable with the same name in capitals overrides the file:

- GitHub: Settings, Secrets and variables, Actions, Variables. The workflow passes each variable to the check.
- Bitbucket: Repository settings, Pipelines, Repository variables. Pipelines exposes them as environment variables.
- Origin: if the repository has no variables, change the committed file.

Variable names: `BLASTOSPEC_COVERAGE_CHECK`, `BLASTOSPEC_REQUIRE_SPEC`, `BLASTOSPEC_CROSS_REPO`, `BLASTOSPEC_SCHEDULED_REVIEW`, `BLASTOSPEC_PR_REMINDER`.
