#!/usr/bin/env node
// Writing rubric: show reader scores and what to fix, plus places worth reading.
//
// Scores come from reading, not from counting (user decision, 2026-12-07).
// The post-reviewer agent reads a post and grades every form axis 0–10 and the
// AdSense value axes A–G against the rubric's band descriptions, citing lines.
// That judgement is stored as a receipt keyed by the post's sha256 and by a
// fingerprint of each axis definition; a changed post or a changed axis makes
// that part stale.
//
// This script never scores. Its checks are finders: they point at lines a
// reader should look at (a term written two ways, a long sentence, code with
// no lead sentence), and a shape summary sets measured facts next to the
// style guide's reference ranges. Search conditions live in lists.yaml `finders`;
// they are not criteria.
//
// The rubric is local-only: <main checkout>/.claude/rubric/ and
// .claude/rules/07-consistency-axes.md, outside git. Without it the script
// prints "skipped" and exits 0, so CI and fresh clones are unaffected.
//
// Usage:
//   node scripts/audit-writing-rubric.mjs <file.md>...          # scores + fixes + candidates
//   node scripts/audit-writing-rubric.mjs --series <dir|title>  # whole series
//   node scripts/audit-writing-rubric.mjs                       # per-series overview
//   node scripts/audit-writing-rubric.mjs --receipt <post.md> <review.json>
//        # store a reader review: validates axes, bands and IDs, appends false
//        # positives and rule gaps to proposals.md, writes the receipt
//   options: --include-drafts  --json <path>  --quiet (score lines only)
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
// Search conditions for finders (not criteria; see lists.yaml `finders`).
const crit = (id) => lists.finders?.[id] ?? {};
const rx = (list, flags = 'g') => (list ?? []).map((p) => new RegExp(p, flags));
const FIXED = new Set(lists.fixed_headings ?? []);

// Fingerprints: a form axis = its whole section in the axes doc (criteria rows
// and band descriptions); the value layer = the AdSense rubric file. A receipt
// keeps the fingerprints it was graded under; a changed one goes stale alone.
const AXES_DOC = join(RUBRIC, '..', 'rules', '07-consistency-axes.md');
const VALUE_DOC = join(RUBRIC, '..', '..', 'docs', 'adsense-audit', 'rubric.md');
const axisSections = new Map();
if (existsSync(AXES_DOC)) {
  const doc = readFileSync(AXES_DOC, 'utf8') + '\n## end\n';
  for (const m of doc.matchAll(/^### ([A-Z]{3,4}) —[^\n]*\n[\s\S]*?(?=^#{2,3} )/gm)) axisSections.set(m[1], m[0]);
}
const hash12 = (t) => createHash('sha256').update(t).digest('hex').slice(0, 12);
function fingerprint(key) {
  if (key === 'VALUE') return existsSync(VALUE_DOC) ? hash12(readFileSync(VALUE_DOC, 'utf8')) : 'none';
  return hash12(axisSections.get(key) ?? '');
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
    // `plain` drops internal link labels too: such a label repeats another post's
    // title, so its terms and acronyms are not this post's own wording.
    const plain = t
      .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
      .replace(/\[([^\]]*)\]\((?:\/|#)[^)]*\)/g, ' ')
      .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
      .replace(/`[^`]*`/g, ' ')
      .replace(/<[^>]+>/g, ' ')
      .replace(/\$[^$\n]+\$/g, ' ');
    recs.push({ n, kind, text: t, clean, plain });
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
  return post.recs.filter((r) => (r.kind === 'prose' || r.kind === 'quote') && !inPreview(post, r.n)).map((r) => r.plain).join('\n');
}
// A "다음 장/편" section names the next chapter's topic; that chapter explains it.
function inPreview(post, n) {
  const s = post.sections.findLast((x) => x.n < n);
  return !!s && /^다음\s?(장|편|글|단계)|예고/.test(s.title);
}
// "Exception Level" spells out EL even without the ACR(Full Name) form.
function spelledOut(acr, text) {
  const words = text.match(/[A-Za-z][A-Za-z0-9]*/g) ?? [];
  for (let i = 0; i + acr.length <= words.length; i++) {
    const run = words.slice(i, i + acr.length);
    if (run.every((w, k) => /^[A-Z]/.test(w) && w[0] === acr[k] && w.length > 1)) return true;
  }
  return false;
}
// Names this post's code defines (macros, enum/task names) are identifiers, not
// acronyms. Log output in code blocks does not count: it uses real acronyms.
function codeNames(post) {
  const out = new Set();
  const def = /#\s*define\s+([A-Z][A-Z0-9_]+)|\b([A-Z][A-Z0-9_]+)\s*(?:\(|=[^=]|,\s*$|;)/g;
  for (const b of post.code) {
    if (/^(text|console|log|output|sh|bash|shell)?$/.test(b.lang) && !b.lines.some((l) => /#\s*define|[;{}]\s*$/.test(l.text))) continue;
    for (const l of b.lines) for (const m of l.text.matchAll(def)) out.add(m[1] ?? m[2]);
  }
  for (const r of post.recs) for (const m of r.text.matchAll(/`([A-Z][A-Z0-9_]+)(?:\(\))?`/g)) out.add(m[1]);
  return out;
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
        // Link labels quote another post's title; quoted text quotes a source.
        const line = r.plain.replace(/"[^"\n]*"|“[^”\n]*”|'[^'\n]*'|‘[^’\n]*’/g, ' ');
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
  const decided = lists.decided ?? {};
  if (decided['NOT-2'] === 'ko-en' ? enKo : koEn && enKo) add('NOT-2', null, `병기 형식: 한글(English) ${koEn} / English(한글) ${enKo}`, decided['NOT-2'] === 'ko-en' ? '한글(English)로 (결정된 형식)' : '한 형식으로');
  const acFull = fmtCount(/\b[A-Z]{2,5}\s?\((?:[A-Z][a-z]+[ -]?){2,}\)/g);
  const fullAc = fmtCount(/(?:[A-Z][a-z]+[ -]){1,5}\([A-Z]{2,5}\)/g);
  if (decided['NOT-3'] === 'acr-full' ? fullAc : acFull && fullAc) add('NOT-3', null, `약어 풀이 형식: ACR(Full) ${acFull} / Full(ACR) ${fullAc}`, decided['NOT-3'] === 'acr-full' ? 'ACR(Full Name)으로 (결정된 형식)' : '한 형식으로');
  if (decided['NOT-5'] === 'KB') for (const r of prose) for (const m of r.clean.matchAll(/\b\d+(?:\.\d+)? ?(KiB|MiB|GiB)\b/g)) add('NOT-5', r.n, `“${m[0]}”`, `${m[1].replace('i', '')} (1024 기준, 결정된 형식)`);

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
    const names = codeNames(post);
    for (const a of acronyms(runningText(post))) {
      if (seen.has(a) || prof.known.has(a) || expanded(a, text) || names.has(a)) continue;
      const re = new RegExp(`(?<![A-Za-z0-9_-])${a}s?(?![A-Za-z0-9_-])`);
      const line = post.recs.filter((r) => (r.kind === 'prose' || r.kind === 'quote') && !inPreview(post, r.n)).find((r) => re.test(r.plain));
      // A table row above the first use whose first cell is the acronym and whose
      // other cells describe it in Korean already introduced it (a command table).
      const defRow = (r) => {
        const cells = r.clean.split('|').slice(1, -1).map((c) => c.trim());
        return cells.length >= 2 && re.test(cells[0]) && cells[0].length <= a.length + 12 && cells.slice(1).some((c) => hangulCount(c) >= 4);
      };
      if (line && post.recs.some((r) => r.n < line.n && r.kind === 'table' && defRow(r))) continue;
      // Spelled out by its words ("Exception Level" for EL) at or before the first use.
      if (line && spelledOut(a, post.recs.filter((r) => r.n <= line.n && r.clean).map((r) => r.clean).join('\n'))) continue;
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
  if ((lists.decided ?? {})['COD-2'] === 'en' ? koC >= crit('COD-2').min_each : koC >= crit('COD-2').min_each && enC >= crit('COD-2').min_each) add('COD-2', null, `코드 주석 한글 ${koC}줄 / 영어 ${enC}줄`, (lists.decided ?? {})['COD-2'] === 'en' ? '주석은 영어로, 설명은 본문으로 (결정된 형식)' : '한 언어로');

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

// ── post shape (reference ranges) ──────────────────────────────────────────
// Measured facts about the post next to the style guide's reference range
// ("참고: 보통 …", lists.yaml `reference`) and the series' median. Outside the
// range means "look for a reason", never a deduction.
const REF = lists.reference ?? {};
function shape(post) {
  const paras = paragraphs(post.recs).filter((p) => !p.quote).map((p) => splitSentences(p.text).length).filter((n) => n > 0);
  const main = post.sections.filter((s) => !FIXED.has(s.title));
  const longest = post.code.reduce((a, c) => (c.lines.length > (a?.lines.length ?? -1) ? c : a), null);
  const wrap = post.sections.find((s) => s.title === '정리');
  let cross = 0;
  for (const r of post.recs.filter((x) => x.kind !== 'blank')) {
    for (const m of r.text.matchAll(/\]\(\/blog\/([^)#\s]+?)\/?(?:#[^)]*)?\)/g)) {
      const t = bySlug.get(m[1]);
      if (t && t.fm.series && t.fm.series !== post.fm.series) cross++;
    }
  }
  return {
    paragraph_sentences: paras.length ? { v: median(paras) } : null,
    main_sections: { v: main.length },
    code_max_lines: longest ? { v: longest.lines.length, line: longest.start } : null,
    summary_bullets: wrap ? { v: wrap.recs.filter((r) => r.kind === 'list' && /^[-*+]\s/.test(r.text)).length, line: wrap.n } : null,
    tags: { v: Array.isArray(post.fm.tags) ? post.fm.tags.length : 0 },
    cross_series_links: { v: cross },
  };
}
const shapeCache = new Map();
function seriesShape(series) {
  if (!series) return {};
  if (shapeCache.has(series)) return shapeCache.get(series);
  const ps = (bySeries.get(series) ?? []).map(shape);
  const out = {};
  for (const k of Object.keys(REF)) {
    const vs = ps.map((x) => x[k]?.v).filter((v) => typeof v === 'number');
    out[k] = vs.length >= 5 ? median(vs) : null;
  }
  shapeCache.set(series, out);
  return out;
}
function outside(k, v) {
  const r = REF[k];
  if (r.min != null && v < r.min) return r.below ?? '적음';
  if (r.max != null && v > r.max) return r.above ?? '많음';
  return null;
}
const rangeText = (r) => (r.min != null && r.max != null ? `${r.min}~${r.max}${r.unit}` : r.min != null ? `${r.min}${r.unit} 이상` : `${r.max}${r.unit} 이내`);
const num = (v) => (Number.isInteger(v) ? String(v) : v.toFixed(1));

// ── reader scores (receipts) ───────────────────────────────────────────────
const FORM = Object.entries(rubric.form ?? {});
const VALUE = Object.entries(rubric.value ?? {});
const receiptPath = (rel) => join(RUBRIC, 'reviews', rel.replace(/\//g, '__').replace(/\.md$/, '.json'));

function formTotal(form) {
  let sum = 0;
  let w = 0;
  for (const [ax, def] of FORM) {
    const v = form?.[ax]?.score;
    if (typeof v !== 'number') continue;
    sum += v * (def.weight ?? 1);
    w += def.weight ?? 1;
  }
  return w ? Math.round((sum / w) * 10) : null;
}
function valueTotal(value) {
  const parts = VALUE.map(([k]) => value?.[k]?.score);
  return parts.every((v) => typeof v === 'number') ? parts.reduce((a, b) => a + b, 0) : null;
}

function readReceipt(post) {
  const rp = receiptPath(post.rel);
  if (!existsSync(rp)) return { status: 'missing' };
  const r = JSON.parse(readFileSync(rp, 'utf8'));
  if (r.sha256 !== sha(post.raw)) return { status: 'stale-content', reviewedAt: r.reviewedAt };
  const stale = Object.entries(r.fingerprints ?? {}).filter(([k, fp]) => fingerprint(k) !== fp).map(([k]) => k);
  const form = Object.fromEntries(Object.entries(r.form ?? {}).filter(([ax]) => !stale.includes(ax)));
  const value = stale.includes('VALUE') ? {} : r.value ?? {};
  const findings = (r.findings ?? []).filter((f) => (f.kind === 'fix' || f.kind === 'violation') && !stale.includes(f.id?.split('-')[0]));
  return {
    status: stale.length ? 'partial' : 'fresh',
    stale,
    reviewedAt: r.reviewedAt,
    form,
    value,
    formTotal: stale.length ? null : formTotal(form),
    valueTotal: stale.includes('VALUE') ? null : valueTotal(value),
    findings,
  };
}

// ── receipt mode ───────────────────────────────────────────────────────────
if (receiptArg) {
  const post = all.find((x) => x.path === resolve(receiptArg));
  const input = fileArgs[0];
  if (!post) fail(`not a post: ${receiptArg}`);
  if (!input || !existsSync(input)) fail('usage: --receipt <post.md> <review.json>');
  const review = JSON.parse(readFileSync(input, 'utf8'));
  const formAxes = new Set(FORM.map(([k]) => k));
  for (const [ax, v] of Object.entries(review.form ?? {})) {
    if (!formAxes.has(ax)) fail(`unknown form axis ${ax}`);
    if (v.score !== null && !(Number.isInteger(v.score) && v.score >= 0 && v.score <= 10)) fail(`${ax}: score must be an integer 0–10 or null (not applicable)`);
    if (v.score !== null && v.score < 9 && !(v.evidence?.length)) fail(`${ax}: a score below 9 needs evidence lines`);
  }
  const missingAxes = [...formAxes].filter((ax) => !(ax in (review.form ?? {})) && rubric.form[ax].per_post !== false);
  if (missingAxes.length) fail(`form axes not graded: ${missingAxes.join(' ')} (use score null for not applicable)`);
  for (const [k, def] of VALUE) {
    const v = review.value?.[k];
    if (!v) fail(`value axis ${k} not graded`);
    if (v.score !== null && !(typeof v.score === 'number' && v.score >= 0 && v.score <= def.max)) fail(`value ${k}: 0–${def.max} or null (미산정)`);
  }
  const kinds = new Set(['fix', 'false-positive', 'rule-gap']);
  for (const f of review.findings ?? []) {
    if (!kinds.has(f.kind)) fail(`finding kind must be fix|false-positive|rule-gap: ${JSON.stringify(f).slice(0, 120)}`);
    if (f.kind !== 'rule-gap' && !rubric.criteria?.[f.id]) fail(`unknown criterion ${f.id}`);
  }
  const receipt = {
    file: post.rel,
    sha256: sha(post.raw),
    rubricVersion: rubric.version,
    reviewedAt: new Date().toISOString(),
    reviewer: review.reviewer ?? 'post-reviewer',
    compared: review.compared ?? [],
    fingerprints: Object.fromEntries([...Object.keys(review.form ?? {}).map((ax) => [ax, fingerprint(ax)]), ['VALUE', fingerprint('VALUE')]]),
    form: review.form,
    value: review.value,
    findings: review.findings ?? [],
    notes: review.notes ?? '',
  };
  writeFileSync(receiptPath(post.rel), JSON.stringify(receipt, null, 2) + '\n');
  const queue = receipt.findings.filter((f) => f.kind !== 'fix');
  if (queue.length) {
    const pq = join(RUBRIC, 'proposals.md');
    const rows = readFileSync(pq, 'utf8').split('\n').filter((l) => /^\| \d+ \|/.test(l)).length;
    const cell = (v) => String(v ?? '').replace(/\\/g, '\\\\').replace(/\|/g, '\\|').replace(/\n/g, ' ');
    const today = new Date().toLocaleDateString('sv-SE');
    const add = queue.map((f, i) => `| ${rows + i + 1} | ${today} | ${f.kind} | ${f.id ?? '—'} | ${post.rel}:${f.line ?? ''} | ${cell(f.msg)} | ${cell(f.fix)} | open |`).join('\n');
    writeFileSync(pq, readFileSync(pq, 'utf8').replace(/\n*$/, '\n') + add + '\n');
  }
  console.log(`✓ receipt ${relative(ROOT, receiptPath(post.rel))}: 형식 ${formTotal(receipt.form) ?? '-'} · AdSense ${valueTotal(receipt.value) ?? '-'} · 고칠 것 ${receipt.findings.filter((f) => f.kind === 'fix').length} · 제안 ${queue.length} → proposals.md`);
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

const results = targets.map((p) => ({
  file: p.rel,
  series: p.fm.series ?? null,
  seriesOrder: p.fm.seriesOrder ?? null,
  draft: p.fm.draft === true,
  receipt: readReceipt(p),
  candidates: check(p).sort((a, b) => (a.line ?? 0) - (b.line ?? 0)),
  shape: shape(p),
  seriesShape: seriesShape(p.fm.series),
}));

const statusNote = {
  missing: '채점 없음',
  'stale-content': '채점 뒤 글이 바뀜',
  partial: '루브릭이 바뀐 축은 다시 채점 필요',
  fresh: '채점 반영',
};
const scoreLine = (r) => {
  const rc = r.receipt;
  if (rc.status === 'missing' || rc.status === 'stale-content') return statusNote[rc.status];
  const v = VALUE.map(([k]) => `${k}${rc.value?.[k]?.score ?? '-'}`).join(' ');
  return `형식 ${rc.formTotal ?? '-'} · AdSense ${rc.valueTotal ?? '-'} (${v})${rc.status === 'partial' ? ` — ${statusNote.partial}: ${rc.stale.join(' ')}` : ''}`;
};

if (!fileArgs.length && !seriesArg) {
  const groups = new Map();
  for (const r of results) {
    if (!groups.has(r.series)) groups.set(r.series, []);
    groups.get(r.series).push(r);
  }
  console.log(`# Writing rubric v${rubric.version} — overview\n`);
  console.log('| Series | Posts | Scored | Avg form | Avg AdSense | Most frequent candidates |');
  console.log('|---|---:|---:|---:|---:|---|');
  for (const [s, rs] of [...groups].sort((a, b) => b[1].length - a[1].length)) {
    const scored = rs.filter((r) => r.receipt.formTotal != null);
    const avg = (k) => (scored.length ? Math.round(scored.reduce((a, r) => a + (r.receipt[k] ?? 0), 0) / scored.length) : '-');
    const counts = new Map();
    for (const r of rs) for (const f of r.candidates) counts.set(f.id, (counts.get(f.id) ?? 0) + 1);
    const top = [...counts].sort((a, b) => b[1] - a[1]).slice(0, 4).map(([id, n]) => `${id}×${n}`).join(' ');
    console.log(`| ${s} | ${rs.length} | ${scored.length} | ${avg('formTotal')} | ${avg('valueTotal')} | ${top} |`);
  }
} else {
  for (const r of results) {
    console.log(`\n## ${r.file}${r.draft ? ' (draft)' : ''} — ${scoreLine(r)}`);
    const rc = r.receipt;
    if (rc.form && Object.keys(rc.form).length) {
      const low = Object.entries(rc.form).filter(([, v]) => typeof v.score === 'number' && v.score < 9).map(([ax, v]) => `${ax} ${v.score}`);
      if (low.length) console.log(`   축: ${low.join(' · ')}`);
    }
    if (quiet) continue;
    const rows = Object.entries(REF).filter(([k]) => r.shape[k]);
    if (rows.length) {
      console.log('   글 모양 (감점 아님 — 참고 범위를 벗어나면 이유가 있는지 본다):');
      for (const [k, d] of rows) {
        const m = r.shape[k];
        const ser = r.seriesShape[k];
        const flag = outside(k, m.v);
        const at = m.line && k === 'code_max_lines' ? ` (L${m.line})` : '';
        console.log(`   · ${d.label}: ${num(m.v)}${d.unit}${at} — 시리즈 보통 ${ser == null ? '-' : num(ser) + d.unit}, 참고 ${rangeText(d)} (${d.rule})${flag ? `  ← ${flag}` : ''}`);
      }
    }
    if (rc.findings?.length) {
      console.log('   고칠 것 (채점):');
      for (const f of rc.findings) console.log(`   - [${f.id}]${f.line ? ` L${f.line}` : ''} ${f.msg} → ${f.fix}`);
    }
    if (r.candidates.length) {
      console.log('   읽을 때 볼 곳 (스크립트 후보, 판정 아님):');
      for (const f of r.candidates) console.log(`   · [${f.id}]${f.line ? ` L${f.line}` : ''} ${f.msg}`);
    }
  }
  const need = results.filter((r) => r.receipt.status !== 'fresh');
  if (need.length) console.log(`\n${need.length}편은 채점이 없거나 낡았습니다 → /review-post ${need.length <= 3 ? need.map((r) => r.file).join(' ') : '<파일>'}`);
}
if (jsonOut) {
  writeFileSync(resolve(jsonOut), JSON.stringify({ rubricVersion: rubric.version, generatedAt: new Date().toISOString(), results }, null, 2));
  console.error(`JSON → ${jsonOut}`);
}
