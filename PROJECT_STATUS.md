# Archived recipient reuse

Updated December 18, 2026. Candidate tested in an isolated environment. Production merge and deployment require the owner's explicit approval.

## Current branch and production baseline

- Development branch `codex/archived-recipient-reuse-20261218`, based on current `main` at `4ecda1bd46ad3dd906554fc9247923d8a8ae0bd8`. Latest tested code is [`607f19e`](https://github.com/BRELDT/Food-order-tracking-and-planning/commit/607f19ecd466988710e640ce9d2c42c5db65482c).
- [GitHub Pages deployment 7860063091](https://github.com/BRELDT/Food-order-tracking-and-planning/actions/runs/44130858742) succeeded at the baseline commit. Live `index.html` and `config.js` matched the checkout.
- In Apps Script Deploy → Manage deployments, both configured production endpoints run **version 29** from November 14. The Google administrator endpoint executes as the accessing user and admits Google accounts. The public endpoint executes as the owner, allows anonymous access, and also serves username sign-in. The unrelated version 1 deployment is outside this release.
- The immutable v29 source and manifest were checked in Project History. The saved v29 source matched the deployed source by length and two checksums. Its local SHA-256 is `52ca55a5c7fa4bd00b6c9795158ee373d76351d24013606f10cd361344f8de28`. The v29 manifest matches the candidate, and the two use the same spreadsheet schema. A verified local Git recovery bundle and a restricted November workbook backup also exist. Take a fresh restricted workbook backup before release.
- Reconciled v29's Rejected Requests workflow, typed deletion confirmation, deleted-submission replay guard, October test-record exclusions, username address permissions, and route diagnostics with main. This candidate also carries main's already-merged persistent username sign-in change, which v29 predates. Users with a v29 password session will need to sign in again upon upgrade.

## Implemented

- Administrators can select an archived source and an editable destination, inspect approved recipient details and review status, and select or deselect individual recipients or all eligible recipients. Selections over 100 are reviewed and confirmed in batches.
- Copy reserves meals and creates new Pending recipient and referral IDs in one locked Sheets batch. It leaves source records untouched. Duplicate checks distinguish names and units, flag possible matches and skip known duplicates or recipients already copied into the destination. Capacity changes trigger a fresh review or a capacity error. Retrying an uncertain response uses the same batch ID.
- The new Pending records retain the exact saved address, delivery and dietary details, and referring organization. A saved Google confirmation or manual review carries forward with its original date. Unverified addresses require review and address edits invalidate the inherited review. The audit records the source event, record IDs, and review metadata. Copy uses zero Maps calls. Explicit **Optimize Route** continues to obtain transient coordinates through the existing Google workflow.
- The existing October [draft PR #1](https://github.com/BRELDT/Food-order-tracking-and-planning/pull/1) supplied the initial archive workflow. Its driver-splitting and unrelated autofill changes are outside this release. Review carryover uses saved application decisions and the originally entered address. [Google Address Validation storage policy](https://developers.google.com/maps/documentation/address-validation/policies)

## Test results

| Check | Baseline | Candidate |
| --- | ---: | ---: |
| Modular automated suite | 103/103 | 106/106 |
| Generated one-file automated suite | — | 106/106 |
| Chromium workflow checks | 12/12 | 13/13 |
| Chromium address checks | 8/8 | 8/8 |

The first baseline shell run could not bind localhost. Both original browser suites also timed out on stale November fixture dates. Enabling localhost and aligning browser clocks with the synthetic dataset resolved those baseline issues. The final candidate passes those same workflows. Syntax, manifest, shared assets, deployment package parity and final diff checks passed.

Tests used a synthetic spreadsheet adapter and mocked Google services. The archive tests covered 1, 2 and 100 recipients, additional batches, preserved source history, address review and unit edits, duplicate protection, lock contention, atomic write failure, lost responses, capacity races, authorization, reporting, approval, routing and PDF preparation. The phone browser test confirmed selecting all, deselecting one, retrying a lost response, approval and opening the delivery PDF controls. Live authentication, Sheets concurrency and Google Maps billing or responses were outside the synthetic tests. No production recipient records were used.

## Release and rollback

1. Obtain explicit owner approval before merge or deployment. Confirm the current Pages commit and both Apps Script deployment versions again. Keep a restricted versioned source and manifest backup and a fresh restricted workbook backup. Plan a window without administrator writes or Sheet edits.
2. From the exact approved candidate, run `npm run check` and `npm run test:bundle`. The generated `.artifacts/apps-script/CommunityMeals-OneFile.gs` replaces `Code.gs` in the existing one-file project. Preserve `appsscript.json`, Script Properties, spreadsheet, services and authorization settings. No schema migration is needed for the v29 workbook.
3. Create one immutable Apps Script version. Repoint both in-use deployments to that version, preserving their endpoint IDs, access and execution identities. Verify the public form and sign-in pages read-only. With an authorized administrator session, verify the deployment version, tab and configuration without creating or changing any real request. Keep the unused v1 deployment out of the release.
4. If verification fails, stop. Repoint both existing endpoints to their prior recorded versions, currently v29. Revert release changes on GitHub Pages if deployed. Coordinate invalidation of username sessions issued by the candidate before reopening access on the older session implementation. Preserve historical data and review any post-release writes before restoring service. Do not use the older v28 as the default rollback for this release.

## Administrator workflow after deployment

Open **Archived Recipients** in the administrator dashboard. Choose **Thanksgiving 2026** as the archived event and **Christmas 2026** as the destination. Select recipients, then choose **Review Copy**. Check the meal total, remaining capacity and duplicate warnings before choosing **Confirm Copy**. If more than 100 are selected, review and confirm the next batch. Switch to Christmas in **Requests**, edit the new Pending records as needed, and approve them. Save the delivery order before preparing the PDF.
