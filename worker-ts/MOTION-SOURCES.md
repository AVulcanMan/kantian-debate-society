## Completed local import

The user explicitly authorized scraping NekoTab. The complete 36,898-record public API snapshot has now been imported, retaining all source IDs and metadata in data/nekotab-motions.json. Together with the existing parli corpus, the local library contains 43,277 distinct motion texts from 46,759 source occurrences. The following original research notes describe source discovery; suggestions about future import are superseded for NekoTab by this completed local import. No Cloudflare changes were made.

# Motion source and provenance notes

Checked during the local motion-library work. These are research links and
future-import leads. The local preview does not fetch, scrape, synchronize, or
write to any of them, and no Cloudflare resource or deployment is involved.

## Verified source links

### NPDL / US high-school parliamentary

| Source | URL | What it provides | Import posture |
| --- | --- | --- | --- |
| NPDL Resolution Tags | <https://www.parliamentarydebate.org/resolution-tags> | NPDL's official resolution landing page; it links to the current NPDL Tableau database. | Link to the landing page and identify it as official. The page embeds/links a JS Tableau view; no stable CSV/API export was verified. |
| NPDL Resolution Database (Tableau) | <https://public.tableau.com/app/profile/npdl/viz/parliresolutions/main> | Official NPDL visualization of the resolution database. | Treat as a human-facing viewer until NPDL confirms export and reuse terms. Do not scrape the workbook. |
| NPDL-TOC current topic announcements | <https://www.parliamentarydebate.org/topics> | Current NPDL-TOC rounds, three topic choices, infoslides, and the topic-strike procedure. | Link as the current official source. Topic text is time-sensitive; retain the page URL and checked date if ever imported. |
| NPDL archive index / old resolutions | <https://www.parliamentarydebate.org/npdltoc> | Official archive navigation plus older circuit pages, including NPDL-TOC, Cal Parli, Jack Howe, CHSSA, and others. | Use each linked page as its own source record; preserve the circuit label shown by NPDL. |
| Cal Parli archive | <https://www.parliamentarydebate.org/calparli> | Public 2018–2021 Cal Parli rounds and elimination topics. | Suitable for a manually reviewed historical expansion; page is an archive, not a live feed. |
| Jack Howe archive | <https://www.parliamentarydebate.org/new-page> | Public 2018–2019 Jack Howe rounds, flights, and elimination topics. | Suitable for a manually reviewed historical expansion. |
| CHSSA archive | <https://www.parliamentarydebate.org/chssa> | Public 2018–2019 CHSSA topics with topic areas and round labels. | Suitable for a manually reviewed historical expansion. |

Tabroom pages are useful corroborating tournament records, but the tournament
administrator controls each page and linked topic document. Examples verified
as publicly readable:

- [NPDL-TOC 2026 invitation](https://www.tabroom.com/index/tourn/index.mhtml?tourn_id=38760&webpage_id=38291) — identifies the NPDL topic committee and links its Topics page.
- [NPDL-TOC 2026 Topics page](https://www.tabroom.com/index/tourn/index.mhtml?tourn_id=38760&webpage_id=38691) — points to `parliamentarydebate.org/topics`.
- [NPDL-TOC 2024 resolutions](https://www.tabroom.com/index/tourn/index.mhtml?tourn_id=29642&webpage_id=28337) — includes round resolutions and infoslides.
- [NPDL E Tournament 2020 resolutions](https://www.tabroom.com/index/tourn/index.mhtml?tourn_id=16196&webpage_id=13952) — includes four rounds of public resolutions and citation rules.
- [NPDL-TOC 2018 resolutions](https://www.tabroom.com/index/tourn/index.mhtml?tourn_id=8841&webpage_id=18842) — includes prelim and elimination resolutions.

### Other credible parliamentary sources

- [American Parliamentary Debate Association rulebook](https://apda.online/about/official-apda-rulebook/) — official format and motion-type definitions. It is a rules source, not a motion archive; use it to label APDA-style records and avoid conflating APDA motions with NPDL topics.
- [APDA public tournament results](https://results.apda.online/core/tournaments/) — official results index with tournament IDs, names, dates, seasons, and links to individual records. It may be a useful provenance directory if a tournament page exposes topics, but no bulk topic export was verified.
- [Philippine Debate Union motion bank](https://phdebate.wordpress.com/category/debate-motions/) — association-maintained public posts for ASDC and Philippine university tournaments. Useful as a separate Asian Parliamentary source; it should not be labeled NPDL or APDA.

## NekoTab access and integration notes

- [NekoTab Motion Bank](https://nekotab.app/motions/) is a public, JavaScript-driven searchable page. The checked page advertised 36,898 records and filters for motion type, format, level, region, topic area, and year range; those counts and labels are publisher claims and can change.
- The page's own inline script revealed a same-origin request at `/motions/api/` with query parameters `q`, `motion_type`, `style`, `level`, `region`, `category`, `year_from`, `year_to`, `sort`, `page`, and `page_size`. This is an observed implementation detail, not a documented or licensed public API. Use a normal link such as `https://nekotab.app/motions/?q=NPDL` or a format/year filter for a user-initiated handoff. Do not make the local preview depend on this endpoint and do not bulk query it without explicit permission.
- Useful, verified filter links include [BP](https://nekotab.app/motions/?style=BP), [World Schools](https://nekotab.app/motions/?style=World+Schools), [Public Forum](https://nekotab.app/motions/?style=Public+Forum), [Lincoln-Douglas](https://nekotab.app/motions/?style=Lincoln-Douglas), [Policy](https://nekotab.app/motions/?style=Policy), [Asians/Australs](https://nekotab.app/motions/?style=Asians%2FAustrals), and [NPDL search](https://nekotab.app/motions/?q=NPDL).
- NekoTab metadata (difficulty, bias, tags, infoslides, tournament naming) should be displayed as NekoTab metadata. It is not an official NPDL, APDA, NSDA, or tournament-committee assertion unless the underlying record links to that authority.

## Recommended future record contract

Keep the current local corpus usable, but add provenance at the occurrence level
before importing any external records. A normalized record should carry:

```text
text_raw, text_normalized, format, motion_type, level,
season, tournament, round, date, region, country,
source_name, source_url, source_record_id, accessed_at,
infoslide, tags, classifier, confidence, needs_review, dedup_key
```

Use `source_url` for the exact page that contains the record and keep a
`source_name` such as `NPDL`, `Tabroom`, `APDA`, or `NekoTab`. Keep an optional
`source_record_id` (Tableau row, Tabroom tournament/page ID, or NekoTab ID)
separate from the local integer ID. Deduplicate identical text only within the
same source/occurrence identity; the same motion appearing at two tournaments
should remain two occurrences so tournament and date provenance is not lost.

The current D1 schema has source metadata on `topics` but not on `resolutions`;
the current CSV also has season, tournament, region, and classification fields
but no canonical source URL. A future import should therefore add a source
catalog/occurrence table or equivalent fields rather than silently assigning the
NPDL or NekoTab URL to every existing row. Until that review happens, show
external archives as links and label the bundled CSV as the local imported
corpus.

## UX recommendation for this local revision

Keep source access as a small “External archives” block near the library
filters. Give every link a source label and format scope, and open it in a new
tab. For local results, display the row's season/tournament/region and the
existing classifier confidence; show a source link only when a canonical URL
has actually been recorded. This makes the distinction between “search the
bundled corpus” and “open an external archive” explicit without making network
access part of local preview behavior.
