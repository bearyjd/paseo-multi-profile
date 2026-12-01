# Release polish

This feature polishes the automated release setup. Stable releases still come from `v*` tags, and the rolling `dev-latest` prerelease stays, all on GitHub only. It has six parts:
- Stable release notes become a hand-written CHANGELOG.md section with GitHub's generated PR list added (choice 1c).
- A local `scripts/release.mjs` helper does the bump and the tag in two commands, `release:prepare` and `release:tag` (2a).
- CI checks that the lockfile version matches package.json (3b).
- A CI job fast-forwards `dev` to `main` on every merge and publishes `dev-latest` through a shared, guarded `dev-publish.sh` (4b).
- The three screenshots move to `assets/screenshots/` and are listed in the manifest's `media` field, with a full manifest check in CI (5b).
- The README Releases section is rewritten (6a).

Human-run probes come first (S0: how gh combines notes, what pushes made with GITHUB_TOKEN trigger, whether 0.17.4 accepts the manifest). Their results gate S3 and select the paths for S5.2 and S6. A new slice, S6.1, prepares the registry listing media with `npm run release:registry`.

The human's answers to the open questions H1–H6 are recorded in [specs.md](specs.md#resolved-questions). The probes have run; see [probes.md](probes.md) for results, including the choice of path A for S5.2.

## Reading order

1. [decisions.md](decisions.md): the facts, the options for each choice, and the recommendations.
2. [plan.md](plan.md): the reconciled implementation plan (S0–S7, order, risks), followed by the plan dispositions.
3. [specs.md](specs.md): the final build specs with acceptance criteria per slice, the resolved questions H1–H6, and then the spec dispositions.
4. [probes.md](probes.md): the S0 probe and S4 fork check results.
