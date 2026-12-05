# Kantian Debate Society — session handoff

Last updated: 2026-10-14

## Exact location

Active development copy:

`C:\Users\yasha\OneDrive\Documents\ChatGPT\Kantian Debate Society`

Archived source used to recover this workspace:

`C:\Users\yasha\Documents\Codex\2026-09-18\con\outputs\kantian-debate-society`

Primary Cloudflare Worker/web application:

`C:\Users\yasha\OneDrive\Documents\ChatGPT\Kantian Debate Society\worker-ts`

The active workspace has an initialized Git directory but no baseline commit or remote. The archived source has no Git repository. Preserve existing files and use targeted patches until a baseline is intentionally created.

## One-sentence product goal

Build a cost-effective practice platform with genuine value for elite debaters: drills must reflect recognizable decisions from real rounds, preserve format-specific strategic constraints, and work locally without requiring an AI call for each rep.

## Current verified state

- 38 drill families.
- 88 original scenarios.
- 47 source-linked situations.
- A dedicated theory course covering the big picture, when to run theory, recommended standards, shell construction, theory responses, and every major paradigmatic issue.
- Site-wide interface copy uses direct task labels and short operational guidance; drill scenarios retain the detail needed for realistic practice.
- 12 public round recordings.
- Supported format filters: BP, LD, PF, Parli, and Policy.
- Three articulation drill families with browser-local audio recording.
- 43,277 distinct motions from 46,759 source records in the local motion corpus.
- Last verification: 16 test files and 72 tests passed; `tsc --noEmit` passed.
- Browser QA showed 38 drills, all five format filters, visible scenario-specific “Round job” text, timestamped YouTube links, and no console warnings or errors.
- Production deployed 2026-10-14 at `https://kantian-debate-society.goldenbaychess.workers.dev` (Worker version `41323b4b-46db-43a6-a629-6a1c0ef2abd9`). Live root and health checks returned HTTP 200.

## Read these first

1. `RELEASE.md` — concise feature, run, validation, and cost summary.
2. `AUDIT-2026-09-19.md` — bugs fixed, curriculum additions, and remaining work.
3. `ELITE-TRAINING-OVERHAUL.md` — editorial standard and timestamp notes for all analyzed rounds.
4. `worker-ts/LOCAL-DEVELOPMENT.md` — local Worker/frontend workflow.
5. `worker-ts/MOTION-SOURCES.md` — motion corpus provenance.

The root `README.md` documents an older Python-oriented foundation and remains useful for the ingestion/evaluation tooling, but `worker-ts` is the main user-facing application.

## Important files

### Practice product

- `worker-ts/public/drill-data.js` — canonical static drill bank, source registry, scenarios, stages, constraints, rubrics, and coach notes.
- `worker-ts/public/practice.js` — browser practice UI: normalization, filtering, timer, progress, local storage, local recorder, source links, and session rendering.
- `worker-ts/public/drill-core.js` — pure reusable drill helpers covered by unit tests.
- `worker-ts/public/index.html` — application markup and practice studio surface.
- `worker-ts/public/index.html#theory` — the complete theory learning route and research shelf.
- `worker-ts/public/practice.css` — practice studio styling.
- `worker-ts/test/drill-core.test.js` — curriculum integrity/count tests and pure helper tests.

### Worker/API

- `worker-ts/src/index.ts` — Worker entrypoint, routing, authentication boundary, security headers, generation/evidence endpoints, and static assets.
- `worker-ts/src/caselist.ts` — optional OpenCaseList adapter with query bounds, HTTPS requirement, response size cap, timeout, normalization, and safe URLs.
- `worker-ts/src/auth.ts` — identity handling.
- `worker-ts/src/repository.ts` — D1/KV persistence, quotas, and caching.
- `worker-ts/src/drills.ts` — optional AI-backed drill API; separate from the free static practice bank.
- `worker-ts/src/generation/` — generation providers and evidence adapters.
- `worker-ts/src/tabroom.ts` — optional Tabroom integration.
- `worker-ts/src/env.ts` — handwritten environment bindings interface.
- `worker-ts/wrangler.jsonc` — Cloudflare bindings and production variables.

### Data and scripts

- `data/` — local motion/evidence source data.
- `data/theory/` — preserved user-contributed theory shell bank plus provenance and editorial notes for future curriculum work.
- `migrations/` — D1 migrations used by the Worker.
- `worker-ts/scripts/local-preview.mjs` — local static/API preview server.
- `worker-ts/scripts/build-static-library.mjs` — builds static motion-library artifacts.
- `worker-ts/scripts/import-nekotab.mjs` — motion import path.
- `prompts/`, `eval/`, and root `tests/` — older Python generation/evaluation pipeline.

## Local commands

From the Worker directory:

```powershell
Set-Location 'C:\Users\yasha\OneDrive\Documents\ChatGPT\Kantian Debate Society\worker-ts'
npm ci
npm test
npm run build
npm run dev:local
```

Then open:

`http://127.0.0.1:4173/#drills`

The local preview intentionally does not perform live Cloudflare AI generation. Do not treat its expected unavailable messages for remote-only endpoints as frontend failures.

Deployment exists as `npm run deploy`, but **do not deploy without an explicit user request**. If running Wrangler commands, first read the available Cloudflare Wrangler and Workers best-practices skills.

## Cloudflare configuration

Worker name: `kantian-debate-society`

Configured bindings in `worker-ts/wrangler.jsonc`:

- D1: `KDS_DB` → database `kantian-debate-society`.
- KV: `GENERATION_CACHE`.
- KV: `EVIDENCE_CACHE`.
- Workers AI: `AI`.
- Static assets: `ASSETS` from `worker-ts/public`.

Production variables currently configure paid-provider disablement, a global daily generation cap of 10, prompt version `resources-v1`, and Workers AI model `@cf/zai-org/glm-4.7-flash`.

Optional secrets/configuration names are declared in `worker-ts/src/env.ts`: Cloudflare Access values, NewsAPI, OpenCaseList, Tabroom, extension origins, and OpenAI fallback credentials. Never print or commit secret values.

## Cost architecture

The core practice studio is static/browser-local:

- Drill selection, timers, rubrics, scoring, filtering, and progress require no model call.
- Audio uses `MediaRecorder`, remains in the current browser tab, and is never uploaded.
- YouTube recordings are references; speeches are paraphrased into original practice situations rather than copied wholesale.
- Public Kut.cards links serve as evidence-research leads; debaters must verify original publications.
- Optional AI generation is separately capped and cached.

## Major fixes already completed

- Changed production `Permissions-Policy` from microphone denial to `microphone=(self)` so the local recorder can function.
- Added visible rendering of each scenario's bespoke `task` as “Round job”; previously tasks existed in data but were normalized away.
- Added YouTube deep links using the first timestamp in a cited moment.
- Restricted OpenCaseList result links to HTTP(S) and added browser-side defense in depth against executable URLs.
- Required HTTPS before attaching an OpenCaseList bearer token.
- Fixed local-storage size pruning so it clones attempts instead of mutating active in-memory attempts.
- Removed obsolete UI code for the sterile 50/25/15 compression ladder; the current compression drill uses realistic speech jobs and 90/65/34-word ceilings.

## Current curriculum coverage

NPDL/Parli recordings cover counterplan competition, definition ambiguity, framework explanation, theory, K strategy, concession auditing, fiat/feasibility, points of order, voter qualification, and final-speech collapse.

Cross-format additions:

- Policy: negative-block allocation, conditional advocacy status, and coherent 2NR/2AR collapse.
- LD: operational value/criterion comparison and strategic framework concession.
- PF: evidence comparison and summary-to-final-focus continuity.
- BP: extension distinctiveness, bench consistency, diagonal comparison, and whip contribution.

The complete recording list, timestamps, and pedagogical rationale are in `ELITE-TRAINING-OVERHAUL.md`.

## Content schema and quality bar

Each drill in `worker-ts/public/drill-data.js` should have:

- Stable `id`, title, skill, `skillGroup`, difficulty, minutes, formats, tags, objectives, instructions, stages, and at least two scenarios.
- Stages with prompt, realistic word/time limits, constraints, success criteria, and a coach note.
- Scenarios with setup, trigger, opponent claim, a concrete `task`, constraints, rubric, and coach notes.
- A source label, URL, timestamp, and provenance note when reconstructed from a real round.

Do not add generic “name three responses” exercises. A strong scenario names a speech position, time pressure, contested decision, and tradeoff. Rubrics should reward warrants, comparison, and ballot consequence rather than jargon or template completion.

After adding content, update the minimum count assertions in `worker-ts/test/drill-core.test.js` only when the new count is intentional. Verify that all drill IDs are unique and all scenarios have tasks.

Useful count check:

```powershell
node --input-type=module -e "import('./public/drill-data.js').then(({DRILLS})=>{const s=DRILLS.flatMap(d=>d.scenarios);console.log({drills:DRILLS.length,scenarios:s.length,sourced:s.filter(x=>x.source?.url).length,videos:new Set(s.filter(x=>x.source?.url?.includes('youtube.com/watch')).map(x=>x.source.url)).size,formats:[...new Set(DRILLS.flatMap(d=>d.formats))].sort(),missingTasks:s.filter(x=>!x.task).length})})"
```

## Known limitations and recommended next work

1. Add complete-flow reconstruction from more Policy, PF, LD, BP, APDA, and World Schools rounds; one round per format is not enough to encode format variance.
2. Create paired first-attempt/elite-revision annotations using consenting debaters and coaches.
3. Validate rubrics through blinded expert scoring and report inter-rater agreement.
4. Add browser-level regression coverage for drill rendering, filters, timer state, recorder failures, and local-storage boundaries. Unit coverage is stronger than full DOM coverage.
5. Add on-device pace, pause, and clipping feedback only after validating it against human intelligibility ratings.
6. Generate Cloudflare binding types from `wrangler.jsonc` and replace the handwritten `src/env.ts` interface during an infrastructure-focused pass.
7. Review the current compatibility date/flag and observability settings against current Cloudflare guidance before changing them; do not update compatibility behavior blindly.
8. The root README's “Phase 0” label is stale relative to the Worker product and should eventually be reconciled rather than deleted.

## Source recordings currently represented

- 2025 NPDL TOC Final: https://www.youtube.com/watch?v=khhf66NnkjQ
- 2026 NPDL TOC Round 5: https://www.youtube.com/watch?v=BNWWZy45aoM
- 2026 TOC Final, Harker LL vs Nueva AG: https://www.youtube.com/watch?v=o6zZobvjBH8
- 2026 NPDL TOC Semifinal: https://www.youtube.com/watch?v=pp1w0WATt00
- 2026 NPDL TOC Quarterfinal: https://www.youtube.com/watch?v=Sx6NsF_dGvc
- 2026 NPDL TOC Round 4: https://www.youtube.com/watch?v=Wfoh-urmubo
- 2026 NPDL TOC Round 6: https://www.youtube.com/watch?v=RcS37QKGLDc
- 2026 NPDL TOC Octofinal: https://www.youtube.com/watch?v=4m4-exRps1I
- 2025 Policy TOC Final: https://www.youtube.com/watch?v=MBPbP4xXKiQ
- NSDA Lincoln-Douglas Final: https://www.youtube.com/watch?v=oZMHj7RwjzY
- 2025 NSDA Public Forum Final: https://www.youtube.com/watch?v=L1Jx28Elszw
- 2025 WUDC Open Final: https://www.youtube.com/watch?v=sUH3dnzLMm0

## Suggested prompt for the next session

> Continue the Kantian Debate Society project at `C:\Users\yasha\Documents\Codex\2026-09-18\con\outputs\kantian-debate-society`. Read `HANDOFF.md`, `AUDIT-2026-09-19.md`, `ELITE-TRAINING-OVERHAUL.md`, and `RELEASE.md` first. The main app is in `worker-ts`. Preserve the static/local-first cost architecture, use real timestamped round situations, keep drills format-specific, run the full tests and TypeScript build, and do not deploy unless I explicitly ask.
