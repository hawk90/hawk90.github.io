#!/usr/bin/env node
// Score blog posts against the local writing rubric and list what to fix.
//
// The rubric (axes, criteria, thresholds, glossary, phrase lists, series
// profiles, review receipts) is local-only: <main checkout>/.claude/rubric/,
// outside git. This script is the generic engine. Without the rubric it prints
// "skipped" and exits 0, so CI and fresh clones are unaffected.
//
// Two kinds of criteria:
//   script — judged here (counts, lists, series baselines), every run
//   agent  — judged by /review-post, stored as a receipt keyed by the post's
//            sha256 and the rubric version; this script only merges a fresh
//            receipt and reports missing or stale ones
//
// Score per axis = 100 − Σ min(cap, findings × per). The total is the
// axis-weighted mean over axes that have a score. A score never replaces the
// finding list: every deduction prints its criterion ID, line and fix.
//
// Usage:
//   node scripts/audit-writing-rubric.mjs <file.md>...          # score posts
//   node scripts/audit-writing-rubric.mjs --series <dir|title>  # whole series, ranked
//   node scripts/audit-writing-rubric.mjs                       # per-series averages
//   node scripts/audit-writing-rubric.mjs --receipt <post.md> <findings.json>
//        # store an agent review: validates criterion IDs, appends false
//        # positives and rule gaps to proposals.md, writes the receipt
//   options: --include-drafts  --json <path>  --quiet (summary lines only)
// Exit: 0 always (report-only), 2 = bad input.
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as yaml from 'js-yaml';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const CONTENT = join(ROOT, 'src/content/blog');

// ── arguments ──────────────────────────────────────────────────────────────
const argv = process.argv.slice(2);
function take(name) {
  const i = argv.indexOf(name);
  if (i === -1) return undefined;
  const v = argv[i + 1];
  argv.splice(i, 2);
  return v;
}
const jsonOut = take('--json');
const seriesArg = take('--series');
const receiptArg = take('--receipt');
const includeDrafts = argv.includes('--include-drafts');
const quiet = argv.includes('--quiet');
const fileArgs = argv.filter((a) => !a.startsWith('--'));

// ── rubric ─────────────────────────────────────────────────────────────────
function rubricDir() {
  if (process.env.WRITING_RUBRIC_DIR) return resolve(process.env.WRITING_RUBRIC_DIR);
  const common = spawnSync('git', ['rev-parse', '--path-format=absolute', '--git-common-dir'], { cwd: ROOT, encoding: 'utf8' });
  const main = common.status === 0 ? dirname(common.stdout.trim()) : ROOT;
  return join(main, '.claude/rubric');
}
const RUBRIC = rubricDir();
if (!existsSync(join(RUBRIC, 'rubric.yaml'))) {
  console.log(`− writing rubric: skipped (no local rubric at ${RUBRIC})`);
  process.exit(0);
}
const load = (name) => yaml.load(readFileSync(join(RUBRIC, name), 'utf8')) ?? {};
const rubric = load('rubric.yaml');
const lists = load('lists.yaml');
const profiles = load('profiles.yaml');
const glossary = (load('glossary.yaml') || []).map((t) => ({
  ...t,
  forms: t.forms.map((f) => ({ ...f, latin: /^[A-Za-z]/.test(f.label), re: new RegExp(f.pattern, 'g' + (f.flags ?? '')) })),
}));
const crit = (id) => ({ ...rubric.defaults, ...(rubric.criteria?.[id] ?? {}) });
const rx = (list, flags = 'g') => (list ?? []).map((p) => new RegExp(p, flags));
const FIXED = new Set(lists.fixed_headings ?? []);

// A criterion's fingerprint = its rubric.yaml entry + its row in the axes doc.
// Receipts keep the fingerprints they judged; a changed one goes stale alone.
const AXES_DOC = join(RUBRIC, '..', 'rules', '07-consistency-axes.md');
const docRows = existsSync(AXES_DOC) ? readFileSync(AXES_DOC, 'utf8').split('\n').filter((l) => /^\| [A-Z]{3,4}-\d+ \|/.test(l)) : [];
function fingerprint(id) {
  const row = docRows.find((l) => l.startsWith(`| ${id} |`)) ?? '';
  return createHash('sha256').update(JSON.stringify(rubric.criteria?.[id] ?? {}) + row).digest('hex').slice(0, 12);
}

function fail(msg) {
  console.error(`✗ ${msg}`);
  process.exit(2);
}

// ── parsing ────────────────────────────────────────────────────────────────
const HANGUL = /[가-힣]/g;
const hangulCount = (s) => (s.match(HANGUL) ?? []).length;

function walk(dir) {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? walk(p) : n.endsWith('.md') ? [p] : [];
  });
}

// A post becomes: frontmatter, line records with a kind, code blocks, H2 sections.
function parse(path) {
  const raw = readFileSync(path, 'utf8');
  const m = raw.match(/^---\n([\s\S]*?)\n---\n?/);
  if (!m) return null;
  let fm;
  try {
    fm = yaml.load(m[1]) ?? {};
  } catch {
    return null;
  }
  const offset = m[0].split('\n').length - 1; // body line 1 = file line offset+1
  const lines = raw.slice(m[0].length).split('\n');
  const recs = [];
  const code = [];
  let fence = null;
  let block = null;
  let math = false;
  lines.forEach((text, i) => {
    const n = i + 1 + offset;
    const f = text.match(/^\s*(```+|~~~+)\s*([\w+-]*)/);
    if (f && (!fence || f[1][0] === fence)) {
      if (!fence) {
        fence = f[1][0];
        block = { start: n, lang: f[2] || '', lines: [] };
      } else {
        fence = null;
        block.end = n;
        code.push(block);
        recs.push({ n, kind: 'fence-end', text: '' });
        return;
      }
      recs.push({ n, kind: 'fence-start', text: '' });
      return;
    }
    if (fence) {
      block.lines.push({ n, text });
      return;
    }
    if (/^\s*\$\$\s*$/.test(text)) {
      math = !math;
      return;
    }
    if (math) return;
    const t = text.trim();
    let kind = 'prose';
    if (!t) kind = 'blank';
    else if (/^#{1,6}\s/.test(t)) kind = 'heading';
    else if (/^\|/.test(t)) kind = 'table';
    else if (/^([-*+]|\d+\.)\s/.test(t)) kind = 'list';
    else if (/^>/.test(t)) kind = 'quote';
    else if (/^!\[/.test(t) || /^<\/?[a-z]/i.test(t)) kind = 'media';
    const clean = t
      .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
      .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
      .replace(/`[^`]*`/g, ' ')
      .replace(/<[^>]+>/g, ' ')
      .replace(/\$[^$\n]+\$/g, ' ');
    recs.push({ n, kind, text: t, clean });
  });
  const headings = recs.filter((r) => r.kind === 'heading').map((r) => {
    const h = r.text.match(/^(#+)\s+(.*?)\s*#*$/);
    return { n: r.n, level: h[1].length, title: h[2].replace(/[*_`]/g, '').trim() };
  });
  // H2 sections
  const sections = [];
  const h2 = headings.filter((h) => h.level === 2);
  h2.forEach((h, i) => {
    const end = i + 1 < h2.length ? h2[i + 1].n : Infinity;
    sections.push({ ...h, recs: recs.filter((r) => r.n > h.n && r.n < end), code: code.filter((c) => c.start > h.n && c.start < end) });
  });
  return { path, rel: relative(ROOT, path), fm, raw, recs, code, headings, sections, offset };
}

// Paragraphs: consecutive prose/quote lines.
function paragraphs(recs) {
  const out = [];
  let cur = null;
  for (const r of recs) {
    if (r.kind === 'prose' || r.kind === 'quote') {
      const t = r.clean.replace(/^>\s?/, '');
      if (!cur) cur = { n: r.n, text: t, quote: r.kind === 'quote' };
      else cur.text += ' ' + t;
    } else if (cur) {
      out.push(cur);
      cur = null;
    }
  }
  if (cur) out.push(cur);
  return out;
}
const splitSentences = (t) =>
  t.split(/(?<=[.!?])\s+(?=\S)/).map((s) => s.replace(/\*\*/g, '').trim()).filter((s) => hangulCount(s) >= 5);

function proseText(post) {
  return post.recs.filter((r) => ['prose', 'quote', 'list', 'table', 'heading'].includes(r.kind)).map((r) => r.clean).join('\n');
}

function sentenceStats(post) {
  const lens = paragraphs(post.recs).filter((p) => !p.quote).flatMap((p) => splitSentences(p.text).map((s) => s.length));
  return { median: lens.length ? median(lens) : null, lens };
}
function median(v) {
  const s = [...v].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}
const sha = (s) => createHash('sha256').update(s).digest('hex');

// ── content set ────────────────────────────────────────────────────────────
const all = walk(CONTENT).map(parse).filter(Boolean);
const visible = all.filter((p) => includeDrafts || p.fm.draft !== true);
const bySlug = new Map(all.filter((p) => p.fm.slug).map((p) => [String(p.fm.slug).replace(/^\/|\/$/g, ''), p]));
const STOP = new Set(['Ch', 'Part', 'Item', '편', '장', '다음', '이전', '원문', '시리즈', '참고']);
const bySeries = new Map();
for (const p of visible) {
  if (!p.fm.series) continue;
  if (!bySeries.has(p.fm.series)) bySeries.set(p.fm.series, []);
  bySeries.get(p.fm.series).push(p);
}
for (const list of bySeries.values()) list.sort((a, b) => (a.fm.seriesOrder ?? 0) - (b.fm.seriesOrder ?? 0));

function profileFor(series) {
  const d = profiles.defaults ?? {};
  const own = profiles.series?.[series] ?? {};
  return { audience: own.audience ?? d.audience, known: new Set([...(d.known_acronyms ?? []), ...(own.known_acronyms ?? [])]), skeleton: own.skeleton };
}

// Series baselines, computed once per series.
const baselineCache = new Map();
function baseline(series) {
  if (baselineCache.has(series)) return baselineCache.get(series);
  const posts = bySeries.get(series) ?? [];
  const medians = posts.map((p) => sentenceStats(p).median).filter((v) => v !== null);
  const sizes = posts.map((p) => hangulCount(proseText(p)));
  const first = new Map();
  const last = new Map();
  const titleShapes = new Map();
  for (const p of posts) {
    const h2 = p.headings.filter((h) => h.level === 2);
    if (h2.length) {
      first.set(h2[0].title, (first.get(h2[0].title) ?? 0) + 1);
      last.set(h2.at(-1).title, (last.get(h2.at(-1).title) ?? 0) + 1);
    }
    const shape = titleShape(p.fm.title);
    titleShapes.set(shape, (titleShapes.get(shape) ?? 0) + 1);
  }
  const share = crit('STR-1').share;
  const pick = (m) => [...m].filter(([, n]) => posts.length >= 5 && n / posts.length >= share).map(([t]) => t)[0] ?? null;
  const shape = [...titleShapes].sort((a, b) => b[1] - a[1])[0];
  let b = {
    n: posts.length,
    sentence: medians.length >= 5 ? { median: median(medians), mad: median(medians.map((v) => Math.abs(v - median(medians)))) } : null,
    size: sizes.length >= 5 ? { p10: pct(sizes, 0.1), p90: pct(sizes, 0.9) } : null,
    firstH2: pick(first),
    lastH2: pick(last),
    titleShape: shape && posts.length >= 5 && shape[1] / posts.length >= 0.6 ? shape[0] : null,
  };
  baselineCache.set(series, b);
  return b;
}
function pct(v, q) {
  const s = [...v].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor(q * s.length))];
}
function titleShape(title = '') {
  const prefix = title.match(/^(Ch(?:apter)?\s?\d+|Item\s?\d+|Part\s?\d+(?:-\d+)?|\d+\.|Recipe\s?\d+)\s*[:.—-]?/i);
  const p = prefix ? prefix[1].replace(/\d+(?:-\d+)?/, 'N').replace(/\s/, ' ') : 'none';
  const sep = /\s—\s/.test(title) ? '—' : /:\s/.test(title.replace(prefix?.[0] ?? '', '')) ? ':' : '-';
  return `${p}|${sep}`;
}

// Acronyms first used in series order: earlier posts define them.
function acronymSeen(series, upTo) {
  const seen = new Set();
  for (const p of bySeries.get(series) ?? []) {
    if (p === upTo || (p.fm.seriesOrder ?? 0) >= (upTo.fm.seriesOrder ?? 0)) break;
    for (const a of acronyms(runningText(p))) seen.add(a);
  }
  return seen;
}
// Running prose only: a table of contents or a catalog table lists acronyms
// that the chapter about them explains, so it is not their first use.
function runningText(post) {
  return post.recs.filter((r) => r.kind === 'prose' || r.kind === 'quote').map((r) => r.clean).join('\n');
}
function acronyms(text) {
  const out = new Set();
  // Document and part numbers (UG585, AN4839, DUI 0553, RM0090) are not acronyms to expand.
  for (const m of text.matchAll(/(?<![A-Za-z0-9_-])([A-Z]{2,5})s?(?![A-Za-z0-9_-])(?! ?\d)/g)) out.add(m[1]);
  return out;
}
function expanded(acr, text) {
  const a = acr.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`${a}\\s?\\((?=[A-Za-z\\uac00-\\ud7a3])|\\(${a}[),]|${a}(?:은|는|이|가)?[^.\\n]{0,40}약자|(?:[A-Z][a-z]+[- ]){1,6}\\(${a}\\)`).test(text);
}

// ── checks ─────────────────────────────────────────────────────────────────
function check(post) {
  const F = [];
  const add = (id, line, msg, fix) => F.push({ id, line, msg, fix });
  const series = post.fm.series;
  const base = series ? baseline(series) : null;
  const prose = post.recs.filter((r) => ['prose', 'quote', 'list', 'table', 'heading'].includes(r.kind));
  const lineHits = (id, patterns, recs = prose, fix) => {
    for (const r of recs) for (const re of patterns) for (const m of r.clean.matchAll(re)) add(id, r.n, `“${m[0].trim()}”`, fix);
  };
  const paras = paragraphs(post.recs);
  const text = prose.map((r) => r.clean).join('\n');
  const hangul = Math.max(1, hangulCount(text));
  const secondH2 = post.headings.filter((h) => h.level === 2)[1]?.n ?? Infinity;

  // KOR
  lineHits('KOR-5', rx(lists['KOR-5']), prose, '맞춤법을 고친다');
  lineHits('KOR-7', rx(lists['KOR-7']), prose, '영어 구조 직역 — 동사 중심 한국어 문장으로');

  // VOI-2 sentence length
  const st = sentenceStats(post);
  const c2 = crit('VOI-2');
  if (base?.sentence && st.median !== null && base.sentence.mad > 0) {
    const z = (st.median - base.sentence.median) / (1.4826 * base.sentence.mad);
    if (Math.abs(z) >= c2.z) add('VOI-2', null, `문장 길이 중앙값 ${st.median}자, 시리즈 ${base.sentence.median}자 (z ${z.toFixed(1)})`, z > 0 ? '긴 문장을 나눈다' : '짧은 문장을 합쳐 호흡을 맞춘다');
  }
  for (const p of paras) for (const s of splitSentences(p.text)) if (s.length > c2.long_sentence) add('VOI-2', p.n, `${s.length}자 문장: “${s.slice(0, 40)}…”`, '한 문장에 주장 하나로 나눈다');

  // VOI-3 same ending run
  const c3 = crit('VOI-3');
  for (const p of paras) {
    const ends = splitSentences(p.text).map((s) => (s.match(/([가-힣]{1,3})[.!?]["”']?$/)?.[1] ?? '').slice(-3));
    let run = 1;
    for (let i = 1; i <= ends.length; i++) {
      if (i < ends.length && ends[i] && ends[i] === ends[i - 1]) run++;
      else {
        if (run >= c3.run) add('VOI-3', p.n, `같은 어미 “~${ends[i - 1]}.” ${run}연속`, '문장을 합치거나 문형을 바꾼다');
        run = 1;
      }
    }
  }

  // VOI-4 paragraph shape
  const c4 = crit('VOI-4');
  let singles = [];
  const flushSingles = () => {
    if (singles.length >= c4.single_run) add('VOI-4', singles[0], `한 문장 단락 ${singles.length}개 연속`, '이어지는 단락을 합친다');
    singles = [];
  };
  for (const p of paras.filter((x) => !x.quote)) {
    const n = splitSentences(p.text).length;
    if (n === 1) singles.push(p.n);
    else flushSingles();
    if (n > c4.max_sentences) add('VOI-4', p.n, `${n}문장 단락`, '주제 전환 지점에서 나눈다');
  }
  flushSingles();

  // VOI-5 emphasis
  const c5 = crit('VOI-5');
  for (const p of paras) {
    const b = (p.text.match(/\*\*[^*]+\*\*/g) ?? []).length;
    if (b >= c5.bold_per_paragraph) add('VOI-5', p.n, `한 단락에 굵은 글씨 ${b}개`, '가장 중요한 하나만 남긴다');
  }
  const callouts = post.recs.filter((r) => r.kind === 'quote' && /^>\s*(⚠️|💡|\*\*(메모|주의|참고|Note|팁)|\[!)/.test(r.text));
  if (callouts.length > c5.callouts) add('VOI-5', callouts[0].n, `콜아웃 ${callouts.length}개`, '경고·함정만 콜아웃으로 남긴다');

  // VOI-6 hedges (only when the rate is high)
  const hedges = [];
  for (const r of prose) for (const re of rx(lists['VOI-6'])) for (const m of r.clean.matchAll(re)) hedges.push({ n: r.n, m: m[0] });
  if ((hedges.length / hangul) * 1000 > crit('VOI-6').per_1k) for (const h of hedges) add('VOI-6', h.n, `“${h.m}”`, '근거가 있으면 단정, 없으면 근거를 찾거나 문장을 지운다');

  lineHits('VOI-7', rx(lists['VOI-7']), prose, '수치·비교로 바꾸거나 지운다');

  // VOI-8 meta talk; the first hit inside the intro is allowed
  let exempt = true;
  for (const r of prose)
    for (const re of rx(lists['VOI-8']))
      for (const m of r.clean.matchAll(re)) {
        if (exempt && r.n < secondH2) {
          exempt = false;
          continue;
        }
        add('VOI-8', r.n, `“${m[0]}”`, '메타 발화를 지우고 내용으로 바로 시작한다');
      }

  // VOI-10 mixed directive forms
  const v10 = lists['VOI-10'] ?? {};
  const imp = (text.match(new RegExp(v10.imperative, 'g')) ?? []).length;
  const sug = (text.match(new RegExp(v10.suggestive, 'g')) ?? []).length;
  if (imp >= v10.min_each && sug >= v10.min_each) add('VOI-10', null, `지시형 ${imp}회 + 권유형 ${sug}회 혼용`, '시리즈의 지시 형식 하나로');

  // NOT-1 glossary
  for (const term of glossary) {
    const used = [];
    for (const f of term.forms) {
      let n = 0;
      let first = null;
      for (const r of prose) {
        const line = r.clean;
        const hl = hangulCount(line);
        const lat = (line.match(/[A-Za-z]+/g) ?? []).join('').length;
        if (f.latin && lat > 3 * Math.max(1, hl)) continue; // an English sentence
        for (const m of line.matchAll(f.re)) {
          if (f.latin && /^[A-Z]/.test(m[0])) {
            const before = line.slice(0, m.index).match(/([A-Za-z]+)\s+$/);
            const after = line.slice(m.index + m[0].length).match(/^\s+([A-Za-z]+)/);
            if ((before && /^[A-Z]/.test(before[1])) || (after && /^[A-Z]/.test(after[1]))) continue; // proper noun
          }
          n++;
          first ??= r.n;
        }
      }
      if (n) used.push({ label: f.label, n, first });
    }
    if (used.length > 1) {
      const minority = [...used].sort((a, b) => a.n - b.n)[0];
      add('NOT-1', minority.first, `“${term.id}” 혼용: ${used.map((u) => `${u.label}×${u.n}`).join(' / ')}`, `한 형태로 (용어집 ${term.status === 'decided' ? '결정' : '제안'}: ${term.preferred})`);
    } else if (used.length === 1 && term.status === 'decided' && used[0].label !== term.preferred) {
      add('NOT-1', used[0].first, `“${used[0].label}” ×${used[0].n}`, `용어집 결정 형태 ${term.preferred}`);
    }
  }

  // NOT-2 / NOT-3 mixed formats inside a post
  const fmtCount = (re) => (text.match(re) ?? []).length;
  const koEn = fmtCount(/[가-힣]{2,}\s?\([A-Za-z][a-z]+(?: [a-z]+)*\)/g);
  const enKo = fmtCount(/\b[A-Za-z]{3,}(?: [A-Za-z]+)*\s?\([가-힣][가-힣 ]*\)/g);
  if (koEn && enKo) add('NOT-2', null, `병기 형식 혼용: 한글(English) ${koEn} / English(한글) ${enKo}`, '한 형식으로 (결정 전: 다수 형식 한글(English))');
  const acFull = fmtCount(/\b[A-Z]{2,5}\s?\((?:[A-Z][a-z]+[ -]?){2,}\)/g);
  const fullAc = fmtCount(/(?:[A-Z][a-z]+[ -]){1,5}\([A-Z]{2,5}\)/g);
  if (acFull && fullAc) add('NOT-3', null, `약어 풀이 형식 혼용: ACR(Full) ${acFull} / Full(ACR) ${fullAc}`, '한 형식으로 (결정 전: 다수 형식 ACR(Full Name))');

  // NOT-4 unit spacing
  for (const r of prose) for (const m of r.clean.matchAll(/(?<![A-Za-z0-9_])(\d+(?:\.\d+)?)(ms|us|µs|μs|ns|MHz|kHz|GHz|Hz|KB|MB|GB|KiB|MiB|GiB|mA|mV|V)\b/g)) add('NOT-4', r.n, `“${m[0]}”`, `${m[1]} ${m[2]}`);

  // NOT-6 hex case
  const lowerHex = /0x[0-9a-f]*[a-f][0-9a-f]*\b/.test(text);
  const upperHex = /0x[0-9A-F]*[A-F][0-9A-F]*\b/.test(text);
  if (lowerHex && upperHex) add('NOT-6', null, '산문에 16진수 대문자·소문자 혼용', '한 형식으로');

  // NOT-7 official casing
  for (const { right, wrong } of lists['NOT-7'] ?? []) for (const r of prose) for (const m of r.clean.matchAll(new RegExp(wrong, 'g'))) add('NOT-7', r.n, `“${m[0]}”`, right);

  // NOT-10 punctuation sets
  if (/\.\.\./.test(text) && /…/.test(text)) add('NOT-10', null, '말줄임표 ...와 … 혼용', '한 형식으로');
  if (/[“”]/.test(text) && /"[^"\n]+"/.test(text)) add('NOT-10', null, '곧은 따옴표와 둥근 따옴표 혼용', '한 형식으로');

  // STR-1 skeleton
  const h2 = post.headings.filter((h) => h.level === 2);
  if (base?.firstH2 && h2[0]?.title !== base.firstH2) add('STR-1', h2[0]?.n ?? null, `첫 H2가 “${h2[0]?.title ?? '없음'}”, 시리즈는 “${base.firstH2}”`, `“${base.firstH2}”로 시작`);
  if (base?.lastH2 && h2.at(-1)?.title !== base.lastH2) add('STR-1', h2.at(-1)?.n ?? null, `끝 H2가 “${h2.at(-1)?.title ?? '없음'}”, 시리즈는 “${base.lastH2}”`, `“${base.lastH2}”로 끝`);

  // STR-2 heading form mix (question vs statement)
  const free = post.headings.filter((h) => h.level <= 3 && !FIXED.has(h.title));
  const q = free.filter((h) => /(\?|나요?$|까요?$|는가$|은가$|인가$)/.test(h.title));
  const minority = Math.min(q.length, free.length - q.length);
  if (minority >= crit('STR-2').min_minority) add('STR-2', (q.length < free.length - q.length ? q[0] : free.find((h) => !q.includes(h))).n, `질문형 ${q.length} / 서술형 ${free.length - q.length} 제목 혼용`, '한 문형으로');

  // STR-3 size
  const size = hangulCount(text);
  if (base?.size && (size < base.size.p10 || size > base.size.p90)) add('STR-3', null, `분량 ${size}자 (시리즈 p10 ${base.size.p10} ~ p90 ${base.size.p90})`, size < base.size.p10 ? '얇음 — 완결성(CMP) 확인' : '쪼갤 후보');

  // STR-6 depth
  for (const h of post.headings) if (h.level >= 5) add('STR-6', h.n, `H${h.level} “${h.title}”`, 'H4까지');
  const firstH2 = h2[0]?.n ?? Infinity;
  for (const h of post.headings) if (h.level === 3 && h.n < firstH2) add('STR-6', h.n, `H2 없는 H3 “${h.title}”`, 'H2를 먼저');

  // STR-7 section balance
  const c7 = crit('STR-7');
  const secSize = post.sections.map((s) => ({ s, n: hangulCount(s.recs.map((r) => r.clean ?? '').join(' ')) }));
  const total = secSize.reduce((a, b) => a + b.n, 0);
  if (post.sections.length >= 3)
    for (const { s, n } of secSize) {
      if (n / Math.max(1, total) > c7.dominant) add('STR-7', s.n, `“${s.title}” 절이 본문의 ${Math.round((n / total) * 100)}%`, '하위 절로 나눈다');
      if (!FIXED.has(s.title) && n < c7.thin_hangul && !s.code.length && !s.recs.some((r) => r.kind === 'table' || r.kind === 'media'))
        add('STR-7', s.n, `“${s.title}” 절이 ${n}자`, '보강하거나 앞뒤 절에 합친다');
    }

  // AUD-2 acronyms first used in series order without expansion
  if (series) {
    const prof = profileFor(series);
    const seen = acronymSeen(series, post);
    for (const a of acronyms(runningText(post))) {
      if (seen.has(a) || prof.known.has(a) || expanded(a, text)) continue;
      const line = post.recs.filter((r) => r.kind === 'prose' || r.kind === 'quote').find((r) => new RegExp(`(?<![A-Za-z0-9_-])${a}s?(?![A-Za-z0-9_-])`).test(r.clean));
      add('AUD-2', line?.n ?? null, `약어 ${a}가 시리즈에서 처음 나오는데 풀이 없음`, `첫 등장에 풀이 (형식: NOT-3)`);
    }
  }

  // AUD-3 section opens with code/table
  for (const s of post.sections) {
    if (FIXED.has(s.title)) continue;
    const first = s.recs.find((r) => r.kind !== 'blank' && r.kind !== 'heading');
    if (first && (first.kind === 'fence-start' || first.kind === 'table')) add('AUD-3', s.n, `“${s.title}” 절이 ${first.kind === 'table' ? '표' : '코드'}로 시작`, '왜 필요한지 한두 문장을 먼저');
  }

  // EXP-2 code without a lead sentence
  for (const c of post.code) {
    const prev = [...post.recs].reverse().find((r) => r.n < c.start && r.kind !== 'blank');
    const output = ['text', 'console', 'log', 'output'].includes(c.lang);
    if (prev && (prev.kind === 'heading' || (prev.kind === 'fence-end' && !output))) add('EXP-2', c.start, prev.kind === 'heading' ? '제목 바로 다음 코드' : '코드 블록이 설명 없이 연속', '코드가 무엇을 보여 주는지 한 문장');
  }

  // EXP-4 vague examples
  lineHits('EXP-4', rx(lists['EXP-4']?.prose), prose, '실제 부품·값으로');
  for (const c of post.code) for (const l of c.lines) for (const re of rx(lists['EXP-4']?.code)) for (const m of l.text.matchAll(re)) add('EXP-4', l.n, `코드의 “${m[0]}”`, '실제 이름으로');

  // DEN-5 intensifiers
  const ints = [];
  for (const r of prose) for (const re of rx(lists['DEN-5'])) for (const m of r.clean.matchAll(re)) ints.push({ n: r.n, m: m[0] });
  if ((ints.length / hangul) * 1000 > crit('DEN-5').per_1k) for (const h of ints) add('DEN-5', h.n, `“${h.m}”`, '지워도 뜻이 같으면 지운다');

  // COD-2 comment language mix
  let koC = 0;
  let enC = 0;
  for (const c of post.code) {
    if (['text', 'json', ''].includes(c.lang)) continue;
    for (const l of c.lines) {
      const cm = l.text.match(/(?:\/\/|\/\*|(?:^|\s)#(?!include|define|if|endif|else|pragma|undef|error)|--)\s*(.+)/);
      if (!cm) continue;
      if (/[가-힣]/.test(cm[1])) koC++;
      else if (/[A-Za-z]{3}/.test(cm[1])) enC++;
    }
  }
  if (koC >= crit('COD-2').min_each && enC >= crit('COD-2').min_each) add('COD-2', null, `코드 주석 한글 ${koC}줄 / 영어 ${enC}줄 혼용`, '한 언어로 (결정 대기: 축 문서 §8-5)');

  // COD-3 comparison labels
  const labels = new Set();
  for (const c of post.code) for (const l of c.lines) {
    const m = l.text.match(/(?:\/\/|#)\s*(Good|Bad|OK|회피|좋은 예|나쁜 예|권장|비권장|✅|❌|O|X)\s*$/);
    if (m) labels.add(m[1]);
  }
  const std = new Set(['Good', 'Bad', 'OK', '회피']);
  const off = [...labels].filter((l) => !std.has(l));
  if (off.length) add('COD-3', null, `비교 라벨 ${[...labels].join(', ')}`, '// Good / // 회피 / // Bad / // OK');

  // COD-4 elision forms
  const elisions = new Set();
  for (const c of post.code) for (const l of c.lines) {
    const t = l.text.trim();
    if (/^\/\*\s*\.\.\.\s*\*\/$/.test(t)) elisions.add('/* ... */');
    else if (/^\/\/\s*\.\.\.$/.test(t)) elisions.add('// ...');
    else if (/^#\s*\.\.\.$/.test(t)) elisions.add('# ...');
    else if (/^(\.\.\.|…)$/.test(t)) elisions.add(t);
  }
  if (elisions.size > 1) add('COD-4', null, `생략 표기 혼용: ${[...elisions].join(', ')}`, '한 형식으로');

  // COD-6 long blocks
  for (const c of post.code) if (c.lines.length > crit('COD-6').max_lines) add('COD-6', c.start, `${c.lines.length}줄 코드 블록`, '나누거나 핵심만 남긴다');

  // COD-8 prompt style in bash blocks
  const bash = post.code.filter((c) => c.lang === 'bash');
  const withPrompt = bash.filter((c) => c.lines.some((l) => /^\s*\$ /.test(l.text))).length;
  if (withPrompt && withPrompt < bash.length) add('COD-8', bash[0].start, `bash 블록 ${bash.length}개 중 ${withPrompt}개만 $ 프롬프트`, '프롬프트 유무를 하나로 (출력이 섞이면 text 블록)');

  // DUP-1 summary vs wrap-up overlap
  const sec = (t) => post.sections.find((s) => s.title === t);
  const sum = sec('한 줄 요약');
  const wrap = sec('정리');
  if (sum && wrap) {
    const g = (s) => {
      const t = s.recs.map((r) => r.clean ?? '').join(' ').replace(/\s+/g, '');
      const set = new Set();
      for (let i = 0; i < t.length - 2; i++) set.add(t.slice(i, i + 3));
      return set;
    };
    const a = g(sum);
    const b = g(wrap);
    const inter = [...a].filter((x) => b.has(x)).length;
    const j = inter / Math.max(1, a.size + b.size - inter);
    if (j >= crit('DUP-1').jaccard) add('DUP-1', wrap.n, `“정리”가 “한 줄 요약”과 ${Math.round(j * 100)}% 겹침`, '정리에는 본문에 없던 연결만, 없으면 생략');
  }

  // NAV-3 related links without reason
  const rel = sec('관련 항목');
  if (rel) {
    const items = rel.recs.filter((r) => r.kind === 'list' && /\]\(/.test(r.text));
    const bare = items.filter((r) => /\)\s*$/.test(r.text));
    if (items.length >= 2 && bare.length / items.length > crit('NAV-3').share) add('NAV-3', rel.n, `관련 항목 ${items.length}개 중 ${bare.length}개가 이유 없이 링크만`, '링크 뒤에 “— 왜 읽을지” 한 구절');
  }

  // NAV-1 link label vs target title: every word of the label (after a
  // "6-03:"-style number) must appear in the target's title or description.
  for (const r of post.recs.filter((x) => x.kind !== 'blank')) {
    for (const m of r.text.matchAll(/\[([^\]]+)\]\(\/blog\/([^)#\s]+?)\/?(?:#[^)]*)?\)/g)) {
      const target = bySlug.get(m[2]);
      if (!target) continue;
      const label = m[1].replace(/`/g, '').replace(/^[^:：]*\d[^:：]*[:：]\s*/, '');
      const hay = `${target.fm.title ?? ''} ${target.fm.description ?? ''} ${target.fm.series ?? ''}`.toLowerCase();
      // All-caps tokens are series abbreviations (PRTOS, ECPP) when not in the title.
      const words = (label.match(/[A-Za-z][A-Za-z0-9+#.-]*|[가-힣]{2,}/g) ?? []).filter((w) => !STOP.has(w) && !/^[A-Z]{3,6}$/.test(w));
      const missing = words.filter((w) => !hay.includes(w.toLowerCase().replace(/(?:을|를|은|는|이|가|의|와|과)$/, '')));
      if (words.length && missing.length) add('NAV-1', r.n, `링크 라벨 “${m[1]}”의 ${missing.map((w) => `“${w}”`).join(', ')}이 대상 제목 “${target.fm.title}”에 없음`, '라벨을 대상 제목에 맞춘다');
    }
  }

  // NAV-4 internal links
  const internal = (post.raw.match(/\]\(\/blog\//g) ?? []).length;
  if (internal < crit('NAV-4').min_links) add('NAV-4', null, `내부 링크 ${internal}개`, '앞뒤 장·관련 글 링크');

  // META
  if (base?.titleShape && titleShape(post.fm.title) !== base.titleShape) add('META-1', null, `제목 형식 ${titleShape(post.fm.title)} (시리즈 ${base.titleShape})`, '시리즈 제목 형식으로');
  const desc = String(post.fm.description ?? '');
  const descSent = desc.split(/(?<=[.!?])\s+/).filter((s) => s.trim()).length;
  if (descSent > 1) add('META-3', null, `description ${descSent}문장`, '한 문장으로');
  const bodyTone = (text.match(/니다[.!?]/g) ?? []).length > (text.match(/[^니]다[.!?]/g) ?? []).length ? 'A' : 'B';
  const descTone = /니다\.?$/.test(desc.trim()) ? 'A' : /다\.?$/.test(desc.trim()) ? 'B' : null;
  if (descTone && descTone !== bodyTone) add('META-3', null, `description 톤 ${descTone}, 본문 톤 ${bodyTone}`, '본문 톤에 맞춘다');
  for (const re of rx(lists['META-5'])) for (const m of String(post.fm.title ?? '').matchAll(re)) add('META-5', null, `제목의 “${m[0]}”`, '과장 없이 다루는 범위를 쓴다');

  return F;
}

// ── scoring ────────────────────────────────────────────────────────────────
const AXES = Object.keys(rubric.axes ?? {});
const scriptAxes = new Set(Object.entries(rubric.criteria ?? {}).filter(([, c]) => c.method === 'script').map(([id]) => id.split('-')[0]));
const receiptPath = (rel) => join(RUBRIC, 'reviews', rel.replace(/\//g, '__').replace(/\.md$/, '.json'));

function score(post, findings) {
  // Script findings that a fresh review marked false-positive (same ID and line)
  // stay listed but stop costing points until the rubric is fixed.
  const rp0 = receiptPath(post.rel);
  if (existsSync(rp0)) {
    const r0 = JSON.parse(readFileSync(rp0, 'utf8'));
    if (r0.sha256 === sha(post.raw)) {
      const fp = new Set((r0.findings ?? []).filter((f) => f.kind === 'false-positive').map((f) => `${f.id}@${f.line ?? ''}`));
      for (const f of findings) if (fp.has(`${f.id}@${f.line ?? ''}`)) f.disputed = true;
    }
  }
  const byCrit = new Map();
  for (const f of findings) if (!f.disputed) byCrit.set(f.id, (byCrit.get(f.id) ?? 0) + 1);
  const axes = {};
  for (const ax of AXES) if (scriptAxes.has(ax)) axes[ax] = { score: 100, source: 'script' };
  for (const [id, n] of byCrit) {
    const c = crit(id);
    const ax = id.split('-')[0];
    axes[ax].score = Math.max(0, axes[ax].score - Math.min(c.cap, n * c.per));
  }
  // agent receipt: deductions from fresh criteria only
  let receipt = { status: 'missing' };
  const rp = receiptPath(post.rel);
  if (existsSync(rp)) {
    const r = JSON.parse(readFileSync(rp, 'utf8'));
    const fresh = r.sha256 === sha(post.raw);
    const staleCriteria = Object.entries(r.fingerprints ?? {}).filter(([id, fp]) => fingerprint(id) !== fp).map(([id]) => id);
    receipt = { status: !fresh ? 'stale-content' : staleCriteria.length ? 'partial' : 'fresh', reviewedAt: r.reviewedAt, rubricVersion: r.rubricVersion, staleCriteria };
    if (fresh) {
      const byC = new Map();
      for (const f of r.findings ?? []) if (f.kind === 'violation' && !staleCriteria.includes(f.id)) byC.set(f.id, (byC.get(f.id) ?? 0) + 1);
      for (const [id, n] of byC) {
        const c = crit(id);
        const ax = id.split('-')[0];
        axes[ax] ??= { score: 100, source: 'agent' };
        if (axes[ax].source === 'script') axes[ax].source = 'script+agent';
        axes[ax].score = Math.max(0, axes[ax].score - Math.min(c.cap, n * c.per));
      }
      for (const id of Object.keys(r.fingerprints ?? {})) {
        const ax = id.split('-')[0];
        if (!staleCriteria.includes(id) && !axes[ax]) axes[ax] = { score: 100, source: 'agent' };
      }
      receipt.findings = (r.findings ?? []).filter((f) => f.kind === 'violation' && !staleCriteria.includes(f.id));
      receipt.falsePositives = (r.findings ?? []).filter((f) => f.kind === 'false-positive');
    }
  }
  // Total = 100 − scale × Σ axis deduction × axis weight. An average over axes
  // would hide one bad axis behind many clean ones.
  let lost = 0;
  for (const [ax, v] of Object.entries(axes)) lost += (100 - v.score) * (rubric.axes[ax]?.weight ?? 1);
  const total = Math.max(0, Math.round(100 - (rubric.scale ?? 0.5) * lost));
  return { total, axes, receipt, coverage: `${Object.keys(axes).length}/${AXES.length} axes` };
}

// ── receipt mode ───────────────────────────────────────────────────────────
if (receiptArg) {
  const post = all.find((x) => x.path === resolve(receiptArg));
  const input = fileArgs[0];
  if (!post) fail(`not a post: ${receiptArg}`);
  if (!input || !existsSync(input)) fail('usage: --receipt <post.md> <findings.json>');
  const review = JSON.parse(readFileSync(input, 'utf8'));
  const findings = review.findings ?? [];
  const kinds = new Set(['violation', 'false-positive', 'rule-gap']);
  for (const f of findings) {
    if (!kinds.has(f.kind)) fail(`finding kind must be violation|false-positive|rule-gap: ${JSON.stringify(f)}`);
    if (f.kind !== 'rule-gap' && !rubric.criteria?.[f.id]) fail(`unknown criterion ${f.id}`);
    if (f.kind === 'violation' && rubric.criteria[f.id].method !== 'agent') fail(`${f.id} is script-judged; report a disagreement as false-positive`);
  }
  const judged = Object.entries(rubric.criteria).filter(([, c]) => c.method === 'agent').map(([id]) => id);
  const receipt = {
    file: post.rel,
    sha256: sha(post.raw),
    rubricVersion: rubric.version,
    reviewedAt: new Date().toISOString(),
    reviewer: review.reviewer ?? 'post-reviewer',
    fingerprints: Object.fromEntries(judged.map((id) => [id, fingerprint(id)])),
    findings,
    notes: review.notes ?? '',
  };
  writeFileSync(receiptPath(post.rel), JSON.stringify(receipt, null, 2) + '\n');
  const queue = findings.filter((f) => f.kind !== 'violation');
  if (queue.length) {
    const pq = join(RUBRIC, 'proposals.md');
    const rows = readFileSync(pq, 'utf8').split('\n').filter((l) => /^\| \d+ \|/.test(l)).length;
    const cell = (v) => String(v ?? '').replace(/\|/g, '\\|').replace(/\n/g, ' ');
    const add = queue.map((f, i) => `| ${rows + i + 1} | ${new Date().toLocaleDateString('sv-SE')} | ${f.kind} | ${f.id ?? '—'} | ${post.rel}:${f.line ?? ''} | ${cell(f.msg)} | ${cell(f.fix)} | open |`).join('\n');
    writeFileSync(pq, readFileSync(pq, 'utf8').replace(/\n*$/, '\n') + add + '\n');
  }
  console.log(`✓ receipt ${relative(ROOT, receiptPath(post.rel))}: ${findings.filter((f) => f.kind === 'violation').length} violations, ${queue.length} → proposals.md`);
  process.exit(0);
}

// ── run ────────────────────────────────────────────────────────────────────
let targets;
if (fileArgs.length) {
  targets = fileArgs.map((f) => {
    const p = all.find((x) => x.path === resolve(f));
    if (!p) fail(`not a post with frontmatter: ${f}`);
    return p;
  });
} else if (seriesArg) {
  const abs = resolve(seriesArg);
  targets = existsSync(abs) ? visible.filter((p) => p.path.startsWith(abs + '/') || p.path === abs) : bySeries.get(seriesArg) ?? [];
  if (!targets.length) fail(`no ${includeDrafts ? '' : 'published '}posts for ${seriesArg}`);
} else {
  targets = visible.filter((p) => p.fm.series);
}

const results = targets.map((p) => {
  const findings = check(p).sort((a, b) => (a.line ?? 0) - (b.line ?? 0));
  return { file: p.rel, series: p.fm.series ?? null, seriesOrder: p.fm.seriesOrder ?? null, draft: p.fm.draft === true, ...score(p, findings), findings };
});

const receiptNote = { missing: '에이전트 검토 없음', 'stale-content': '에이전트 검토 이후 글 변경', partial: '바뀐 기준은 재검토 필요', fresh: '에이전트 검토 반영' };
const axisLine = (r) => Object.entries(r.axes).filter(([, v]) => v.score < 100).map(([a, v]) => `${a} ${v.score}`).join(' · ') || '감점 없음';

if (!fileArgs.length && !seriesArg) {
  const groups = new Map();
  for (const r of results) {
    if (!groups.has(r.series)) groups.set(r.series, []);
    groups.get(r.series).push(r);
  }
  console.log(`# Writing rubric v${rubric.version} — script criteria, per series\n`);
  console.log('| Series | Posts | Avg | Min | Top criteria |');
  console.log('|---|---:|---:|---:|---|');
  const rows = [...groups].map(([s, rs]) => {
    const counts = new Map();
    for (const r of rs) for (const f of r.findings) counts.set(f.id, (counts.get(f.id) ?? 0) + 1);
    const top = [...counts].sort((a, b) => b[1] - a[1]).slice(0, 4).map(([id, n]) => `${id}×${n}`).join(' ');
    return { s, n: rs.length, avg: Math.round(rs.reduce((a, r) => a + r.total, 0) / rs.length), min: Math.min(...rs.map((r) => r.total)), top };
  });
  for (const r of rows.sort((a, b) => a.avg - b.avg)) console.log(`| ${r.s} | ${r.n} | ${r.avg} | ${r.min} | ${r.top} |`);
} else {
  const ranked = seriesArg ? [...results].sort((a, b) => a.total - b.total) : results;
  for (const r of ranked) {
    console.log(`\n## ${r.file}${r.draft ? ' (draft)' : ''} — ${r.total}점 (${r.coverage}, ${receiptNote[r.receipt.status]})`);
    console.log(`   ${axisLine(r)}`);
    if (quiet) continue;
    for (const f of r.findings) console.log(`   - [${f.id}]${f.line ? ` L${f.line}` : ''} ${f.msg} → ${f.fix}${f.disputed ? '  (오탐 제기됨 — 감점 제외, proposals.md)' : ''}`);
    for (const f of r.receipt.findings ?? []) console.log(`   - [${f.id}·agent]${f.line ? ` L${f.line}` : ''} ${f.msg} → ${f.fix}`);
    if (r.receipt.staleCriteria?.length) console.log(`   ! 기준 변경으로 재검토 필요: ${r.receipt.staleCriteria.join(' ')}`);
  }
  if (seriesArg) {
    const counts = new Map();
    for (const r of results) for (const f of r.findings) counts.set(f.id, (counts.get(f.id) ?? 0) + 1);
    console.log(`\n# ${results.length} posts, avg ${Math.round(results.reduce((a, r) => a + r.total, 0) / results.length)} — findings by criterion: ${[...counts].sort((a, b) => b[1] - a[1]).map(([id, n]) => `${id}×${n}`).join(' ')}`);
  }
  const needReview = results.filter((r) => r.receipt.status !== 'fresh');
  if (needReview.length) console.log(`\n${needReview.length}편은 에이전트 기준(AUD·EXP·CON·ORG·CMP·PRC·FAC·EVI 등)이 아직 반영되지 않았습니다 → /review-post ${needReview.length <= 3 ? needReview.map((r) => r.file).join(' ') : '<파일>'}`);
}
if (jsonOut) {
  writeFileSync(resolve(jsonOut), JSON.stringify({ rubricVersion: rubric.version, generatedAt: new Date().toISOString(), results }, null, 2));
  console.error(`JSON → ${jsonOut}`);
}
