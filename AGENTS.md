<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

## TechTracker UI/UX & Architecture Rules

Before modifying any frontend route, shared component, or backend contract:

1. Read [DESIGN.md](./DESIGN.md) for Canon tokens, shapes, typography, and no-gradient/no-blur rules.
2. Read [UX_GUIDELINES.md](./UX_GUIDELINES.md) for mandatory attendance/evidence rules (no GPS, no facial recognition, EXIF stripping, 2–3 interactions), 44×44px mobile touch targets, 320–1920px zero-overflow requirements, and role layouts. Use canonical domain terms from [GLOSSARY.md](./GLOSSARY.md) in UI copy and docs.
3. Reuse shared primitives documented in [docs/ux/contracts/SHARED_COMPONENTS.md](./docs/ux/contracts/SHARED_COMPONENTS.md) (`PageHeader`, `SectionCard`, `StatusBadge`, `EmptyState`, `KeyValue`, `ResponsiveTable`, `DataTableToolbar`, `DataTablePagination`, `StickyActionBar`, `ConfirmDialog`, `SmartDutyClock`, `AuditLogView`) instead of hand-rolling headers, tables, or empty states; document new `src/components/shell/` primitives there.
4. Preserve additive API contracts in [docs/ux/contracts/API_CHANGES.md](./docs/ux/contracts/API_CHANGES.md) (document new routes there) and RBAC rules (coordinator batch/room isolation; `INTERNAL_STAFF_ONLY` remarks hidden from students).
5. Run the verification checklist in `UX_GUIDELINES.md` (`lint`, `typecheck`, `npm test` for unit tests, `npm run build`, `npm run test:backend` for schema-synced `cargo test`, `cargo clippy --all-targets -- -D warnings`, plus `npm run test:integration` and `npx playwright test --workers=1` when servers are running) before completing work. `techtracker-backend` is a binary-only crate (never pass `--lib`). Place parallel worktrees under `.worktrees/` with a dedicated `CARGO_TARGET_DIR` per concurrent Rust worker.

## Second Brain

- Before major work: run `big-brain search techtracker`.
- After major work: publish a handoff via `big-brain handoff techtracker <file.json>` (check `big-brain handoff --help` and existing `docs/audits/*handoff.json` for required schema fields).

## Agent skills

### Issue tracker

Issues and specs are tracked in GitHub Issues (`hermarDev/TECHTRACKER`). See `docs/agents/issue-tracker.md`.

### Triage labels

Default canonical triage labels (`needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix`). See `docs/agents/triage-labels.md`.

### Domain docs

Single-context (`GLOSSARY.md` + `docs/adr/` at repo root). See `docs/agents/domain.md`.

### Coding standards

Review rules and judgement calls live in `CODING_STANDARDS.md`.

## Automation routing (mandatory, token-saving)

Before doing any deterministic, repeated, or context-flooding task by hand (tests, lint, scans, counts, sync/env/git checks, CSV/JSON summaries, renames, scaffolds), route it first:

```bash
python3 scripts/automate.py auto "<task>"        # classifies, then runs the python part; summary only into context
python3 scripts/automate.py classify "<task>"    # route only: PYTHON | HYBRID | LLM + closest catalog task
```

- `PYTHON` → run the runner (`run verify|audit|sync|env|git|inventory|data|scaffold|codemod`); never read full logs/test output/data rows into chat.
- `HYBRID` → run the python finder/measurer first; LLM does only the judgment/fix part on its summary.
- `LLM` → proceed with agent judgment; do not hand-do deterministic sub-steps the catalog flags.
- High-risk (`codemod --write`, upgrades, migrations): dry-run/preview first, human/LLM approves.
- After adding routes, shell components, env keys, or `scripts/*`/`package.json` scripts: run `python3 scripts/automate.py upgrade` (auto-regenerates `docs/AUTOMATION.md` table, auto-registers new scripts as HYBRID placeholders in `scripts/automation/catalog.json`, writes `scripts/automation/pending.json`), then clear pending actions (document routes/components/env keys in contracts/`.env.example`), reclassify placeholders, and re-run `doctor` + `selftest`. This is the auto-upgrade path as the system grows; CI also gates on `selftest`+`doctor`. Unregistered = will be missed next session.
