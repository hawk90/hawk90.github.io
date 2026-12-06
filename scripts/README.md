# scripts

## Diagrams (TikZ → SVG)

All diagrams live as `.tex` next to their compiled `.svg` under `public/images/blog/<series>/`. The shared design tokens are in `public/images/blog/_design.tex`.

```bash
npm run diagrams         # incremental — only rebuild changed .tex
npm run diagrams:force   # full rebuild
npm run diagrams:watch   # auto-rebuild on .tex save (requires fswatch)
npm run audit:diagrams   # verify .tex/.svg structure and orphan artifacts
npm run audit:diagram-accessibility # alt coverage, broken refs, unreferenced SVGs
npm run review:diagrams  # build a human review sheet for visual candidates
npm run audit:diagram-quality # rank palette/effect candidates for visual review

# build a single file
bash scripts/build-diagrams.sh public/images/blog/dsa/diagrams/item20-quicksort-partition.tex
```

The build script auto-selects `xelatex` (when `fontspec` or Hangul is present) or `pdflatex`, then converts via `pdftocairo -svg`.

### Embedding in markdown

```mdx
import Diagram from '@components/blog/Diagram.astro';

<Diagram src="dsa/diagrams/item20-quicksort-partition" alt="Quicksort partition" />
<Diagram src="gof/relationships" alt="GoF 23 patterns" caption="패턴 관계도" />
```

The `alt` text is the diagram's entire accessibility surface. Both embedding
paths render `<img src="...svg">`, and a browser loading an SVG through `<img>`
never exposes the file's internal DOM to assistive technology, so a `<title>` or
`<desc>` inside the `.svg` is not announced. `audit:diagram-accessibility`
therefore checks alt coverage at the reference site along with broken references
and unreferenced artifacts; it does not inspect SVG internals and never writes.

The `src` is the path under `/images/blog/`, with or without `.svg`.

### Adding a new diagram

1. Create `public/images/blog/<series>/diagrams/<name>.tex` (input `../../_design.tex` for shared styles).
2. Run `npm run diagrams` (or have `npm run diagrams:watch` running).
3. Reference via `<Diagram>` in markdown.

## Other scripts

### Industrial Ethernet article examples

```bash
node scripts/verify-industrial-ethernet-series.mjs
```

Requires the repository's Node dependencies and `clang`. Extracts examples from
all twelve Industrial Ethernet chapters, checks synthetic packet/timing inputs,
compiles the release-time arithmetic with ASan/UBSan, parses shell syntax, and
checks Markdown rendering, internal links, fragments and image paths. It needs
no private source checkout, root privileges, VM or physical NIC. It does not
reproduce the articles' historical captures or validate hardware timing.

### CAN Bus article examples

```bash
python3 -m venv /tmp/can-review-venv
/tmp/can-review-venv/bin/python -m pip install python-can==4.6.1 cantools==40.7.1
node scripts/verify-can-bus-series.mjs --python /tmp/can-review-venv/bin/python
```

Requires the repository's Node dependencies and `clang`. Extracts the twelve
drafts' examples, checks timing, stuffing, arbitration keys, ESR fields, DLC,
SDO and PGN parsing, and runs actual cantools/python-can virtual round trips
and failure cases. Renders Markdown and checks links and image paths. Shell
examples receive syntax checks only; no physical CAN interface or Linux vcan
is configured. `--report /path/result.json` writes the results and article hashes.

### Modern Embedded Recipes Part3 toolchain examples

```bash
ARM_TOOLCHAIN_BIN=/path/to/arm-gnu-toolchain/bin \
MODERN_TOOLCHAIN_WORK=/tmp/modern-toolchain-check \
node scripts/verify-modern-recipes-toolchain.mjs
```

Requires Arm GNU tools with newlib, QEMU ARM, Clang, Make, CMake and Ninja.
Extracts Part3-01 through 11 examples and generates platform glue in the work
folder. Checks ARM objects, ELF/strip, data/BSS startup, RAM execution, NOLOAD,
constructors, newlib/nano, heap boundaries, optimization, archive order and
Make/CMake linker dependencies. Includes expected failures and ASan/UBSan.
Writes `commands.json` and `report.json` with article hashes. No downloads or
repository content writes. Historical tables, silicon timing, picolibc,
Linux sysroots, full HAL builds and remote CI remain outside this check.

### Modern Embedded Recipes RTOS foundations

```bash
ARM_TOOLCHAIN_BIN=/path/to/arm-gnu-toolchain/bin \
FREERTOS_KERNEL_DIR=/path/to/FreeRTOS-Kernel-11.2.0 \
MODERN_RTOS_WORK=/tmp/modern-rtos-check \
node scripts/verify-modern-recipes-rtos-foundations.mjs
```

Uses official FreeRTOS-Kernel V11.2.0 sources, Arm GNU 14.2.Rel1 with C headers,
and QEMU ARM. Extracts Modern Part6-01 through 03 application examples and
creates FreeRTOSConfig, startup, linker script and CMSDK UART glue in work.
Runs the actual ARM_CM3 kernel: ISR assertions/priority limits, periodic drift,
preemption/cooperation, tickless count and reload limit, zero-tick period
rejection, and disconnect during authentication. Checks heap/size output
against the article. No source downloads or repository content writes; writes
commands, output, article/kernel hashes and results as JSON. QEMU counts do
not establish physical WCET, jitter or power consumption.
Also checks that the cited-symbol index includes both file and directory scopes.

### Write safety

Scripts that rewrite content now preview by default. Pass `--apply` only after
reviewing their output. The ChatGPT archiver refuses to replace an existing
archive unless `--overwrite` is explicit. `npm run gate:tooling` enforces these
contracts for content-migration scripts.

### Security & admin workstream

```bash
npm run audit:security-admin # updates reports/security-admin/latest.{md,json}
npm run gate:security-admin  # fails while deterministic P0 findings remain
npm run gate:security-admin -- --artifact dist # also asserts no static OAuth routes shipped
npm run test:search          # terminology aliases and short-acronym regressions
npm run test:topics          # topic ID, parent, and hierarchy-cycle regressions
npm run test:classification  # explicit-topic migration and fallback regressions
npm run test:relations       # curated learning-path relation validation
npm run audit:classification # classification-source inventory before taxonomy migration
npm run gate:classification  # fails if a document falls back to legacy/path taxonomy
npm run audit:lifecycle      # review/evidence lifecycle inventory
npm run build:governance-queue # bounded Claude review queue from all inventories
npm run audit:knowledge-model # verifies terminology, taxonomy, relations, and refreshes governance reports
npm run audit:tags           # tag vocabulary baseline — URL splits, label drift, malformed tags
npm run fix:tags             # preview tag repairs (add -- --apply to write)
npm run audit:series-structure # series identity, entry point, continuity, exit link
npm run audit:connectivity   # dead-end / unreachable articles, bare "여기" anchors
npm run audit:content-readiness # refreshes global staleness, fact-density, image, and series review queue
npm run audit:coverage          # counts published + draft content and flags draft-only series
npm run audit:staleness:all    # detects stale date/future-tense claims in published + draft content
npm run audit:resource-freshness # finds curated books/sites due for a fresh web review
npm run audit:industry-watch    # reads feeds, GitHub releases, and arXiv into an industry-change queue
npm run migrate:topics       # preview path → explicit topic migration (add -- --apply to write)
```

Run the report before a Claude Code security batch. The gate deliberately does
not treat OAuth deployment decisions as pass/fail source checks; those remain
explicit manual reviews in the report.

`audit:content-readiness` is deliberately informational: its P1/P2/P3 signals
rank review work but never assert a correction or bulk-change frontmatter. Its
companion Claude command is `.claude/commands/content-readiness-run.md`.

`audit:content-readiness` includes draft content when running prose staleness
checks. Unpublished manuscripts can contain expired dates, future-tense claims,
and obsolete recommendations before publication. The coverage report separates
published, draft, and draft-only series; it never publishes or changes frontmatter.

`audit:resource-freshness` and `audit:industry-watch` are discovery aids, not
automatic recommendation engines. The former schedules a fresh review of the
curated inventory in `data/resource-tracking.yaml`; the latter collects recent
items from `data/industry-watch.json` and writes a queue under
`reports/industry-watch/`, while `state.json` remembers items already seen.
A reviewer still verifies edition, authority,
relevance, and overlap before updating `data/resource-tracking.yaml`.

For a recurring weekly pass:

```bash
npm run audit:industry-watch -- --since-days 14
npm run audit:resource-freshness
npm run audit:content-readiness
```

### Secret scan

```bash
npm run audit:secrets # updates reports/secrets/latest.{md,json}
npm run gate:secrets  # fails on credential-shaped content or artifacts
npm run gate:dependencies # fails on high-severity production dependency advisories
```

The scan covers Markdown, public text assets, and the final `dist` artifact.

### Writing rubric

```bash
npm run audit:rubric                                   # per-series overview
npm run audit:rubric -- --series src/content/blog/embedded/modern-recipes
npm run audit:rubric -- <post.md>...                   # scores, fixes, candidate lines
```

Shows reader-given scores and what to fix for each post, plus candidate lines
worth reading. Scores come from reading, not counting: a reviewer grades every
form axis 0–10 by band description and the AdSense axes A–G, citing lines, and
`--receipt <post.md> <review.json>` stores that grade keyed by the post's
sha256 and by a fingerprint of each axis definition. A changed post, or a
changed axis, makes only that part stale. The script's own checks are finders:
they list lines (a term written two ways, code with no lead sentence) and never
score. Each post also gets a shape summary (paragraph length, section count,
longest code block, summary bullets, tags, cross-series links) next to the
style guide's reference range and the series median; outside the range means
"look for a reason", never a deduction. The rubric is local-only (`<main checkout>/.claude/rubric/`); without it
the script prints "skipped" and exits 0. pre-push runs it on the pushed posts
and never blocks.

### Tooling contract audit

```bash
npm run audit:tooling # validates every script's static syntax and npm entrypoint
npm run gate:tooling  # fails on a syntax or missing-entrypoint finding
npm run verify:release # runs every publish-blocking check and creates a verified dist artifact
```

- `sync-book-notes.mjs` — syncs `../book-notes/<series>/` into the linear-algebra and set-theory posts; dry run by default, writes only with `--apply` (CLAUDE.md §12).
- `archive-chatgpt-share.mjs` — stores a share page as original HTML, per-message JSON, readable Markdown, and downloaded images.

  ```bash
  npm run archive:chatgpt -- 'https://chatgpt.com/share/<id>'
  # If ChatGPT serves an empty shell, save the fully rendered page in your browser first:
  npm run archive:chatgpt -- --input ~/Downloads/chat.html
  ```

  A share page's embedded conversation stream is preferred over rendered HTML, so
  its original Markdown code, lists, and tables are not round-tripped through an
  HTML converter. Each archive includes:

  - `conversation.full.md` and `conversation.json` — every extracted message;
  - `conversation.md` — exact duplicate blocks removed;
  - `duplicates.json` — removed block → retained block mapping, using a SHA-256
    fingerprint of `role + NUL + original Markdown`;
  - `topics/` — one Markdown file per top-level (`#`) topic, plus `index.json`.
  - `verification.json` — message-ID, role, duplicate, and topic-source integrity checks.
  - `antipatterns.md` / `phases.md` — numbered sections classified separately;
    `classification.json` keeps their source-message mapping.

### LLM anti-pattern corpus

```bash
npm run build:llm-antipatterns -- --archive archives/chatgpt-<id>
```

Builds `llm-antipatterns/`: category chunks of at most 60 atomic `AP-*`
sections, a retrieval manifest, and an exact-duplicate merge map. It does not
silently apply semantic merges; those need a separately reviewed LLM pass.

```bash
npm run review:semantic-merges -- --input archives/chatgpt-<id>/llm-antipatterns
```

This creates a conservative same-category candidate queue and an LLM review prompt without changing the corpus.
