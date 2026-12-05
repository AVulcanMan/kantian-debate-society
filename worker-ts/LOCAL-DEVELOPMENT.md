# KDS motion library — local edition

The library contains **43,277 distinct motion texts from 46,759 source occurrences**: the complete 36,898-record NekoTab snapshot plus 9,861 existing parli occurrences. Motion wording is deduplicated after Unicode normalization, case folding and whitespace normalization. Repeated wording keeps its tournament, format, source and infoslide occurrences.

## Run

Requires Node.js 24 or later. From `worker-ts`:

```sh
npm ci
npm run dev:local
```

Open http://127.0.0.1:4173/#library. The server binds only to loopback and loads bundled data into local SQLite. There are no Cloudflare requests or updates. Stop with Ctrl+C.

The default view searches all sources. Filter by format, topic, year, tournament, region, season or motion type. Use the source collection choices to restrict to NekoTab or the existing parli corpus. Search includes motion text, infoslides and provenance. Copy and prep selection include the infoslide. Saved motions stay in this browser only. The header counts distinct wording; source occurrences are separately identified. There is no 10,000-record cutoff in this local edition.

Online generation, account history, evidence and Tabroom services are unavailable in the local preview. Selecting a motion fills the prep form without automatically submitting it.

## Data and provenance

- `data/nekotab-motions.json`: complete source snapshot, including original IDs, source fields, URLs and retrieval time.
- `data/parliresolutions_classified.csv`: existing KDS parli dataset.
- `data/motion-bank-audit.json`: verified counts and format breakdown.
- `worker-ts/scripts/import-nekotab.mjs`: resumable public endpoint importer, capped at 100 records per request, sequential requests with a delay and retries. It verifies record count and unique source IDs before writing the combined snapshot. Its cached pages are not bundled.

The imported NekoTab snapshot was explicitly requested by the user. Runtime search uses only the local snapshot. The UI trims format labels, combines the equivalent labels `Australs/Asians` and `Asians/Australa` into `Asians/Australs`, and treats missing, `N/A` or `University` format labels as unspecified. All original labels remain in the source snapshot. Format subtotals may overlap when the same wording occurs in more than one format.

`KDS_LOCAL_CORPUS` may point to another local parli CSV before starting. The bundled NekoTab snapshot is required. Restart after backend or dataset changes; refresh after frontend changes.

## Validation and implementation

```sh
npm run build
npm test
```

The unified local API is implemented in `src/motion-bank.ts` and invoked by `scripts/local-preview.mjs`; its SQLite setup is in `scripts/motion-bank-data.mjs`. The older deployment route and configuration are preserved. This is a local implementation, not a Cloudflare rollout. No production database migrations, configuration or deployment have been performed.
