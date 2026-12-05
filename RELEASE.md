# Kantian Debate Society — training release

Local source: this folder. Cloudflare site: https://kantian-debate-society.goldenbaychess.workers.dev/#drills

## Included

- 38 drill types and 88 original reusable scenarios across NPDL, Policy, LD, PF, and BP. The bank now includes negative-block allocation, value-criterion integration, summary-to-final-focus continuity, BP extension strategy, theory triage, shell construction, theory responses, paradigmatic issues, K/theory layering, live rebuttal compression, and three articulation tracks. Forty-seven scenarios link to source material, including twelve public round recordings.
- A dedicated theory course teaches the abuse story, when to run theory, interpretation/violation/standards/impacts, a priori evaluation, remedies, competing interpretations, reasonability, RVIs, no RVIs, norm-setting, in-round abuse, and format-specific application.
- Timed stages, word counts, post-attempt coaching, self-review, daily circuits, local progress, local-only audio playback, and JSON export. Self-assessment is not automated argument judging.
- 43,277 distinct archived motions from 46,759 source occurrences. Full source and infoslide provenance, filters, search, saved shortlist, and prep handoff.
- Motion generation remains available. Browser reuse first, shared durable cache second, a new native Workers AI request only on a miss or explicit fresh request. Successful fresh requests also become reusable.
- Structured prep worksheets with local save/download. Other AI prep formats retain existing authenticated endpoints.

## Run locally

From `worker-ts`, with Node 24+:

```
npm ci
npm run build:library
npm run dev:local
```

Open http://127.0.0.1:4173/#drills. The local preview intentionally makes no Cloudflare/AI calls. Generation runs through the deployed Worker; a local preview shows a clear unavailable message rather than consuming AI resources.

## Verify and deploy

```
npm run build
npm test
npx wrangler deploy --dry-run
npx wrangler d1 migrations apply kantian-debate-society --remote
npm run deploy
```

Migration 0004 adds a cache table; it does not modify existing history. Existing secrets are preserved. Do not commit local Wrangler credentials or .dev.vars.

## Cost and scale

Core drills, evidence-query construction, progress, audio recording, and motion searches run in the browser. Static assets are served directly by Cloudflare; the archive loads only when the library is opened, with six concurrent chunk downloads and search in a Web Worker. The practice page does not download the archive or upload recordings. No per-user backend rows are required for practice. Progress is device-local rather than synchronized across devices.

Generation is deliberately scarce: the existing atomic D1 guard caps new generations at 10 across the entire application per UTC day, including failed provider attempts. Cached public results skip history writes. Native inference is bounded to 16 KiB prompt text and 768 output tokens, with no automatic external paid-provider fallback. Motion and round-set cache entries persist; time-sensitive briefs expire after 24 hours. Practice stays usable at the generation limit.

Cloudflare documents static requests as free and unlimited, and Workers AI includes a daily 10,000-neuron allocation. That AI allocation is ACCOUNT-wide. Other applications can consume it, and paid accounts can incur overages: this application's call cap is not an account billing cap. No upgrade, credit purchase, or live AI inference was performed during this release. Monitor the account allocation before expanding generation. Thousands of practice users are supported by the static architecture; a thousands-user production load test has not been performed. Generation capacity is intentionally not thousands of fresh calls a day.

References:
- https://developers.cloudflare.com/workers/static-assets/billing-and-limitations/
- https://developers.cloudflare.com/workers-ai/platform/pricing/

## Pedagogical inspiration

Original scenarios, not copied evidence cards or speeches. Selected situations are reconstructed from timestamped public recordings; links are provenance, not endorsement:
- NPDL theory guide: https://www.parliamentarydebate.org/news/2026/4/7/theory-guide
- Circuit Debater kritiks: https://ld.circuitdebater.org/w/index.php/Kritiks
- DebateDrills word economy: https://www.debatedrills.com/blog/word-economy-bootcamp-part-2-recording-yourself
- Debate Learning drills: https://www.debate-learning.com/drills
- 2026 TOC Final: https://www.youtube.com/watch?v=o6zZobvjBH8
- 2026 NPDL TOC Semifinal: https://www.youtube.com/watch?v=pp1w0WATt00
- 2026 NPDL TOC Quarterfinal: https://www.youtube.com/watch?v=Sx6NsF_dGvc
- 2026 NPDL TOC Round 5: https://www.youtube.com/watch?v=BNWWZy45aoM
- 2025 NPDL TOC Final: https://www.youtube.com/watch?v=khhf66NnkjQ

Theory and kritik norms vary by event, tournament, and judge. Format labels guide practice selection; they are not tournament rules. Auto-generated transcripts can mishear technical language, so timestamped exercises paraphrase the round state and link back to the video for checking. Scenario claims need research before use in a real round.

## Validation

The TypeScript build passes and all 72 automated tests pass. Local-browser QA verified that the studio initializes with 38 drills and exposes BP, LD, PF, Policy, and Parli filters; the theory route has no narrow-viewport overflow; the new drills show their scenario jobs and sources; the recorder states that audio remains local; and the page emits no browser console warnings or errors. Provider calls were mocked in automated tests.

Production was deployed on 2026-10-14 as Worker version `41323b4b-46db-43a6-a629-6a1c0ef2abd9`. Wrangler reported no pending D1 migrations. The public root and `/__health` returned HTTP 200 after deployment; the health response confirmed storage, cache, and AI bindings.
