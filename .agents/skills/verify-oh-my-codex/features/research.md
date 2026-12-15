# Audit the evidence for a claim

A user can see why a claim needs more work and check when corroboration and a counter-search make it eligible.

## Sub-features

- `research-claim` records an unsupported statement.
- `research-observe` distinguishes one source group from two.
- `research-review` records the counter-search and reopens the saved audit.

## How to get to it (user POV)

Use `omc research -` with `claim`, `observe`, `review` and `audit`. The detail view of
the audit includes the claim and the observations behind the verdict.

## Driving it with verify.mjs

Preconditions:

- The baseline is clean. The helper supplies two local sample records, a delivery receipt and a shelf count.

Run `./.agents/skills/verify-oh-my-codex/verify.mjs research` and check these steps.

- **Claim.** Create `count` under `stock` with the statement “There are three boxes.” Expect `ready: false` and `no support`.
- **Corroborate.** Record line 1 of `intake.txt` and then `recount.txt` as supporting observations in separate groups. The first still needs independent corroboration. After the second, `audit` lists only `missing counter-search`.
- **Review.** Record that both counts agree and no other counts were supplied. Expect `ready: true`.
- **Reopen.** A fresh `audit` with `detail: true` reports two sources. Match its book to `book.json` and compare the observations with the two captured records.

## Gotchas

- Reusing a source under a different group is rejected. Two observations alone cannot satisfy the counter-search requirement.
- The records are synthetic inputs for testing the audit rules. This journey does not fetch or validate external sources.
