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

### Modern Embedded Recipes RTOS IPC examples

```bash
ARM_TOOLCHAIN_BIN=/path/to/arm-gnu-toolchain/bin \
FREERTOS_KERNEL_DIR=/path/to/FreeRTOS-Kernel-11.2.0 \
MODERN_IPC_WORK=/tmp/modern-ipc \
node scripts/verify-modern-recipes-rtos-ipc.mjs
```

Uses official FreeRTOS V11.2.0, Arm GNU 14.2.Rel1 and QEMU ARM. Extracts
Part6-04 through 06 examples and generates platform glue in the work folder.
Checks event coalescing/counting, counting saturation versus notification wrap,
mutex inheritance and SPI timeout/success/I/O-error contracts, owner assertions,
recursive depth, noncopyable C++ guard ownership, pointer pool exhaustion and
failed-send ownership counts, queue sets, overwrite and stream short writes. Size/tick observations depend on this harness; physical STM32 ADC,
EXTI, DMA and board timing are outside the runtime checks. Writes command logs,
source hashes and results to JSON without editing repository content.

### Modern Embedded Recipes firmware size example

```bash
ARM_TOOLCHAIN_BIN=/path/to/arm-gnu-toolchain/bin \
CODE_SIZE_WORK=/tmp/modern-code-size \
node scripts/verify-modern-recipes-code-size.mjs
```

Extracts Part8-10's two C files and generates Cortex-M3 startup/linker support
under the work folder. Builds six configurations, checks retained/removed symbols,
runs each in QEMU, and compares raw binaries before and after stripping debug
information. The report records tool versions, source hash, sizes and commands.
This measures a small freestanding fixture, not a product's size or board timing.

### Modern Embedded Recipes WCET preparation example

```bash
ARM_TOOLCHAIN_BIN=/path/to/arm-gnu-toolchain/bin \
WCET_WORK=/tmp/modern-wcet \
node scripts/verify-modern-recipes-wcet.mjs
```

Extracts Part8-12's bounded decoder. Checks input partitions and generated
escape round trips under Clang ASan/UBSan, then builds Arm O0/O2 fixtures and
records virtual SysTick counts in QEMU. A separate short-period timer fixture
must reject wrap with an error exit. Generated source, ELF hashes and command
logs stay in the work folder. Counts are not physical cycles or WCET bounds.

### Modern Embedded Recipes Quartus project preparation

```bash
QUARTUS_WORK=/tmp/modern-quartus \
node scripts/verify-modern-recipes-quartus.mjs
```

Extracts Part11-14's RTL, self-checking testbench, SDC and project Tcl.
Runs Icarus simulations and Verilator lint for divisors 1/3/100/257, then
checks that a terminal-count mutation fails the testbench. Tcl doubles exercise
project setup and missing-file/device/clock failures. These are local contract
checks, not Quartus synthesis, device support or timing validation. Command
logs and results stay in the work folder.

### Modern Embedded Recipes stack pattern and frame example

```bash
ARM_TOOLCHAIN_BIN=/path/to/arm-gnu-toolchain/bin \
STACK_WORK=/tmp/modern-stack \
node scripts/verify-modern-recipes-stack.mjs
```

Extracts Part8-09's pre-C fill, stack probes, scanner and nested C functions.
Runs the scanner under Clang ASan/UBSan, executes the actual Cortex-M3 MSP
probes in QEMU, compares the observed nested-call SP delta with GCC `.su`
frames, and requires overlapping data/stack placement to fail at link time.
This does not execute RTOS stack checks, exceptions, MPU or stack-protector
fault paths. Generated artifacts and command logs stay in the work folder.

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

### CXL security capability inventory

```bash
node scripts/verify-cxl-security-inventory.mjs
CXL_SECURITY_WORK=/tmp/cxl-security node scripts/verify-cxl-security-inventory.mjs --capture
```

Extracts the complete decoder from CXL Chapter 14 and checks 13 synthetic inputs,
including separate PCIe/CXL IDE headers and malformed snapshots. Optional capture
requires `qemu-system-x86_64` with q35 CXL and local Unix socket permission. It boots
a disposable diskless, networkless model, stops its CPUs after firmware enumeration,
then records PCI snapshots and 32-bit CXL component-header reads through QMP/QTest.
`report.json` includes raw-data hashes, assigned locations and model version.
This reads capability headers only: it does not execute DOE discovery, SPDM,
key programming, protected traffic or TSP transitions. No host PCI resources open.

### PCIe-to-CXL protocol and port-state recipe

```bash
node scripts/verify-modern-recipes-pcie-cxl.mjs
MODERN_CXL_WORK=/tmp/modern-cxl node scripts/verify-modern-recipes-pcie-cxl.mjs --capture
```

Extracts Part11-15's complete Flex Bus decoder and runs 13 synthetic cases,
including Type1/2/3 protocol masks, distinct control/status, malformed DVSECs and
PCI chain failures. Optional capture delegates to the existing diskless QEMU
collector (`verify-cxl-security-inventory.mjs`), verifies snapshot hashes and
reads Revision2 Flex Bus DVSECs for the root port and Type3 endpoint. Requires
QEMU q35 CXL and local Unix sockets. It does not boot Linux, configure regions,
read device memory, emulate physical training or test cache coherence/performance.

### DMA linked-list and buffer-reuse checks

```bash
DMA_REVIEW_WORK=/tmp/dma-review node scripts/verify-performance-dma.mjs
```

Extracts Performance Engineering Part3-03's complete PL080 C module, builds it
for ARM926EJ-S, and boots a diskless/networkless QEMU Versatile/PB model. Requires
`arm-none-eabi-gcc`, binutils and `qemu-system-arm`; optional `ARM_TOOLCHAIN_BIN`
selects the compiler directory. Checks payload and guard words for burst1/4/16,
notification disabled, skipped middle descriptor and a setting outside the example's
selected burst encodings (hardware encoding7 is valid but not selected here).
The generated driver verifies MMU/data-cache disabled, bounds completion polling
and exits nonzero on mismatches. Also checks an explicit double-buffer schedule
(safe/equal-deadline/late, finite batch and CPU backlog). Schedule times are assumed
inputs; no burst throughput, physical timing, cache behavior or STM32H7 execution.

### WFI boundary and sleep energy budget

```bash
POWER_REVIEW_WORK=/tmp/power-review node scripts/verify-modern-recipes-power.mjs
```

Extracts Part8-11's complete Cortex-M3 idle module and Node budget module. Builds
an ordinary object without the injection hook, then runs guarded and deliberately
unprotected variants in QEMU mps2-an385. Requires Arm GNU/binutils/QEMU; optional
`ARM_TOOLCHAIN_BIN` selects the compiler directory. Records IRQ/SysTick counts,
already-ready work, a timer-only wake and a preserved entry PRIMASK. The QEMU
virtual clock is instruction-driven; no current, power or physical latency is measured.
Budget checks use assumed phase durations/current/voltage at one boundary, including
transition time, per-phase energy, crossover and malformed inputs. No Stop/Standby,
clock gating, DVFS or FreeRTOS tickless execution is claimed.

The combined `verify-modern-recipes-code-size-power-wcet.mjs` entry now delegates
to the three current executable verifiers and writes each report in its own work
subdirectory. Set `ARM_TOOLCHAIN_BIN` for the pinned size/WCET toolchain; use
`--power-only` to run just the wake/budget checks. Historical prose-pattern and
unchanged-title assertions are no longer used as execution evidence.

### MMIO access width and register side effects

```bash
MMIO_REVIEW_WORK=/tmp/mmio-review node scripts/verify-performance-mmio.mjs
```

Extracts Performance Part3-07's exact C source and builds Cortex-M3 O0/O2 objects
with GCC 14.2.1 (set `ARM_TOOLCHAIN_BIN` if needed). Checks seven O2 disassembly
functions and runs QEMU mps2-an385 three times: normal O0/O2 and an expected
halfword-access fault. The HardFault handler must report the precise fault address
and status; an arbitrary QEMU failure does not pass. Uses real SysTick read-clear
and NVIC W1S/W1C model semantics, including zero/full clear masks, without an ISR
race. Records source/article hashes, generated harnesses, ELF, assembly and commands.
No hardware latency, cache/bus ordering, Linux mapping or PCI completion is tested.
The Part3 aggregate entry supports `--mmio-only`; its full legacy path still encounters
unrelated static assertions in other unchanged chapters and is not claimed to pass.

### Per-job power/performance choice

```bash
POWER_CHOICE_WORK=/tmp/power-choice node scripts/verify-performance-power-choice.mjs
```

Extracts Performance Part3-09's two exact Node modules and executes the public
example. Checks equal-work energy comparisons, transition time replacing idle,
break-even power on both sides, completion deadline boundaries, window overflow,
work/units mismatch and invalid/overflowing numeric inputs. Stores extracted source,
article/source hashes, demo output and results in `report.json`. All power and time
inputs are assumed; no power sensor, board timing, governor change, OPP transition
or CPU placement is exercised. Caller work labels/counts do not prove output equality.
The Part3 aggregate supports `--power-only` for this calculation verifier. As with
its other selected entries, this does not repair unrelated legacy full-series checks.

### SPI transaction boundary and failure contract

```bash
SPI_DRIVER_WORK=/tmp/spi-driver node scripts/verify-modern-recipes-spi-driver.mjs
```

Extracts Modern4-08's four C files. Requires host Clang/ASan/UBSan, GCC14.2.1
and Arm binutils (optional ARM_TOOLCHAIN_BIN) plus QEMU11.1.4. Runs15 host
contract cases and an early-CS negative build, cross-compiles the F407 port and
checks STRB/LDRB data accesses. Two diskless/netless netduinoplus2 runs record
the installed model's mismatched JEDEC reply and8 versus4 flash transfers when
DR reads are included/omitted. These are observations, not successful flash
communication. GPIO CS is not wired to the flash model; physical timing and
controller/slave recovery are untested. A changed QEMU behavior requires
reviewing the raw trace and updating the article. All commands/source hashes,
assembly and traces remain in the work directory.

### PCI TSM names and observation limits

```bash
PCI_TSM_WORK=/tmp/pci-tsm node scripts/verify-security-pci-tsm.mjs
node scripts/verify-security-pci-tsm.mjs --capture 0000:5e:00.0
```

Extracts Embedded Security Ch13's two exact Node modules and exercises real
temporary directories/files. Covers identical names with three synthetic hidden
state labels, blank/missing attributes, absent directories/managers, inconsistent
names, malformed text, directory-as-file and EACCES (skipped explicitly as root).
Invalid PCI addresses and malformed observations are rejected. Requires Node and
a POSIX filesystem for the permission fixture. `--capture` reads only the selected
/sys function's TSM attributes and the class listing; it performs no connect,
disconnect, bind or PCI writes. Reports retain source hashes, per-fixture raw
observations, time window and non-atomic scope. No TDISP/CXL TSP/IDE/TVM security
operation is verified; a collection exit0 is not a security-success result.

### NPU compiler estimates and controlled sensitivity

```bash
VELA=/tmp/npu-venv/bin/vela NPU_PYTHON=/tmp/npu-venv/bin/python \
NPU_MODEL=/tmp/person_detect.tflite NPU_REVIEW_WORK=/tmp/npu-review \
node scripts/verify-modern-recipes-npu.mjs
```

Requires Vela5.2.0 and its Python dependencies in a separate environment, the
hash-pinned TFLite Micro person model, Node, and a fresh work directory. The post
contains pinned installation/download commands. No network download happens in
the verifier. It extracts the exact Python CSV checker and sensitivity INI from
Part12-03, compiles three U55 MAC configurations and two flash-clock variants,
and checks each per-layer maximum and every cycle column against the summary.
A separate renamed-system run exposes Vela5.2.0's system-name-dependent bus
width selection. Two actual compiler failures and eight damaged CSV cases must
be rejected. Logs, environments, configurations, model/source hashes and
compiled artifacts are retained. These are compiler estimates, with no model
inference, accuracy, physical timing, contention or power measurements.
