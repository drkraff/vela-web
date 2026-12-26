# Vela engineering playbook v2

Help a contractor turn a voice note into an accurate quote they can confidently send. Spend founder time on product decisions, money, customer data and changes that are hard to undo.

Work in [drkraff/vela-web](https://github.com/drkraff/vela-web) on branches based on `main`. Never push to `drkraff/quoteSnap`.

## 1. Protect these outcomes

Treat these as acceptance criteria for every change that touches them.

- Contractors can access only their own work. Customers see only the intended quote through its approval link. Keep private notes, storage keys and internal data out of customer documents and messages.
- Preserve explicit selling prices. Apply configured markup exactly once to eligible material costs. Flag ambiguous prices for review. Never invent a price.
- The quote, PDF and approval page agree on items, rounding and total for the same version. A customer can approve only the version they saw.
- Sent quotes stay frozen. Revisions start as duplicates.
- Saved drafts survive app restarts. Retrying a sync or upload creates no duplicate items or charges.

## 2. Choose the right level of supervision

Use the highest applicable risk level. Approval to implement does not authorize a merge or production action.

| Risk | Examples | Agent action |
|---|---|---|
| Low | Docs, isolated tests, typos | Proceed within scope and verify. |
| Routine | Localized bug fix, small refactor | State a short plan, then proceed. |
| High | Pricing, AI extraction, sync, customer documents | Get approval for the approach, proof and recovery plan before coding. |
| Restricted | Actions listed below | Get explicit approval for the specific action first. |

**Always ask before** production writes including test accounts, auth changes, payments, SMS, push, migrations, IndexedDB version changes, secrets or environment changes, and deleting data or files. Never edit an applied migration.

Never commit credentials or `.env` files. Never print passwords, tokens or customer phone numbers. Use synthetic data in tests and shared proof. Redact logs and screenshots before sharing.

## 3. Give the agent a small, testable task

For routine work, one sentence can cover the brief. For larger tasks, use these four lines.

> **Outcome** — What should the contractor or customer be able to do?<br>
> **Scope** — What can change, what stays untouched, and what can we reuse?<br>
> **Acceptance** — Give a concrete example with expected results.<br>
> **Evidence** — What test, recording or preview will demonstrate success?

For a new feature or UI change, show a rough preview first. Wait for founder feedback before full implementation.

- Prefer existing patterns when their assumptions still hold. Explain any new dependency, abstraction or schema. Optimize for maintainability.
- Keep one coherent change per PR. Around 500 added lines including tests, split independent work or explain why keeping it together is safer. Never trim tests to hit a target.
- Prefer clear names and tests. Reserve comments for non-obvious constraints, external references or legal requirements.
- Give one agent ownership of each PR. After two failed attempts at the same problem, stop and report the evidence, remaining uncertainty and next option. Escalate sooner if scope or risk grows.

## 4. Prove the behavior

**Bug fixes.** Start with a reproduction, a failing test or a documented observation. Investigate credible reasoning about a flaw and establish evidence before changing behavior. Record why speculative findings were dismissed. Add a regression test that fails before and passes after, or explain why that is impractical.

**High-risk work.** Verify against the original example independently of the implementation. Use an existing fixture, a second reviewer or a founder-run scenario. Check what happens on failure as well as success.

**Voice changes.** Build a small set of synthetic or authorized recordings with expected customer, items, quantities, prices and totals. Keep these examples separate.

| Spoken input | Expected result |
|---|---|
| “The camera cost me $90” with 10% markup | $99 selling price |
| “Charge $90 for the camera” with 10% markup | $90 selling price |
| “40 feet of conduit at $8 a foot” | $320 |
| “Two hours of labor, actually make that three” at $20/hour | One labor line totaling $60 |

Run the same cases before and after. Report how many totals matched exactly, any missing or invented items, and latency and cost when available. Distinguish known failures from new ones. These examples do not authorize work on parked bugs.

Keep one end-to-end check from recording through draft, PDF and approval in a test environment. For recording changes, also test real uploads on iPhone Safari and Android Chrome. For offline changes, disconnect, restart and reconnect.

## 5. Ship and verify

1. **Check locally.** Use Node 22 and run the commands below. Use an isolated test database for integration tests. Compare failures with unchanged `main` in the same environment. Report skipped checks and new failures explicitly.
2. **Review.** Summarize what changed for the contractor, what could go wrong, proof and how to recover. Open the attached evidence yourself. Resolve material findings. Recheck after any new commit.
3. **Merge.** Require actual passing CI on the latest commit, no conflicts and founder approval. Missing checks mean hold. The only approval exception is a clean PR of at most 200 added lines changing only tests, fixtures or test helpers, with all checks passed and no unresolved material findings. Squash-merge it and report it.
4. **Verify the release.** Confirm the intended commit deployed. Check the affected flow and error logs without exposing customer data. Use staging for writes unless production testing was explicitly approved. If verification is blocked, report exactly what remains unverified.
5. **Close.** Mark product work done after verification. If a release breaks quoting, exposes data or risks incorrect totals, pause further releases, alert the founder immediately and propose a safe rollback or forward fix. Get approval before production action.

```sh
npm ci
npm run typecheck:web
npm run typecheck:backend
npm run test:web
npm run test:backend
npm run build
npm run test:integration --workspace=apps/backend
```

## 6. Keep the process light

Start with a reliable Node 22 CI baseline, then automate the core quote flow and grow the voice examples from real mistakes. Track time to a sendable quote, manual corrections and send success. When mistakes repeat, improve the design or add an automated check. Retire rules that no longer help.

Use one short update when a decision is needed or work is ready. Lead with the result, link the PR, state the evidence and name the remaining risk. No board, watcher or custom agent command is required.
