import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, existsSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';

const work = mkdtempSync(join(tmpdir(), 'make-contracts-'));
const make = process.env.GNU_MAKE ?? 'gmake';
const env = { ...process.env, LC_ALL: 'C' };
for (const key of ['MAKEFLAGS', 'MFLAGS', 'GNUMAKEFLAGS', 'CC', 'CFLAGS', 'CPPFLAGS', 'LDFLAGS', 'LDLIBS']) delete env[key];
const write = (name, value) => { mkdirSync(dirname(join(work, name)), { recursive: true }); writeFileSync(join(work, name), value); };
function run(command, args, expected = 0) {
  const result = spawnSync(command, args, { cwd: work, env, encoding: 'utf8' });
  if (result.error) throw result.error;
  const output = (result.stdout ?? '') + (result.stderr ?? '');
  console.log(`$ ${command} ${args.join(' ')}\n${output.trim()}`);
  assert.equal(result.status, expected, output);
  return output;
}
const mk = (file, args = [], expected = 0) => run(make, ['--no-print-directory', '-f', file, ...args], expected);
console.log(`Workspace: ${work}`);
write('dry.mk', 'SIDE := $(shell touch parsed)\nall:\n\t@touch ordinary\n\t+@touch forced\n');
mk('dry.mk', ['-n']);
assert.ok(existsSync(join(work, 'parsed')));
assert.ok(existsSync(join(work, 'forced')));
assert.ok(!existsSync(join(work, 'ordinary')));
write('vars.mk', 'CC := $(or $(CC),gcc)\nEFFECTIVE_CC := $(or $(CC),gcc)\nall:\n\t@echo "cc=[$(CC)] effective=[$(EFFECTIVE_CC)] origin=[$(origin CC)]"\n');
assert.match(mk('vars.mk', ['CC=']), /cc=\[\] effective=\[gcc\] origin=\[command line\]/);
assert.match(mk('vars.mk'), /cc=\[cc\] effective=\[cc\] origin=\[file\]/);
mkdirSync(join(work, 'store'));
write('store/output', 'old');
write('input', 'input');
utimesSync(join(work, 'input'), 1000, 1000);
utimesSync(join(work, 'store/output'), 2000, 2000);
write('vpath.mk', 'VPATH := store\noutput: input\n\t@echo rebuilt > $@\n');
mk('vpath.mk', ['output']);
assert.ok(!existsSync(join(work, 'output')));
utimesSync(join(work, 'input'), 3000, 3000);
mk('vpath.mk', ['output']);
assert.equal(readFileSync(join(work, 'output'), 'utf8').trim(), 'rebuilt');
assert.equal(readFileSync(join(work, 'store/output'), 'utf8'), 'old');
write('priority.mk', '%: %.c\n\t@echo USER > $@\n');
write('foo', 'builtin input');
write('foo.out.c', 'user input');
mk('priority.mk', ['foo.out']);
assert.equal(readFileSync(join(work, 'foo.out'), 'utf8'), 'builtin input');
write('precious.mk', '.DELETE_ON_ERROR:\n.PRECIOUS: partial\npartial:\n\t@echo partial > $@\n\t@false\n');
mk('precious.mk', [], 2);
assert.ok(existsSync(join(work, 'partial')));
if (process.platform === 'darwin') {
  const article = readFileSync(new URL('../src/content/blog/tools/build/gnu-make/chapter07-practical.md', import.meta.url), 'utf8');
  const block = [...article.matchAll(/^```makefile\n([\s\S]*?)^```/gm)].map(m => m[1]).find(b => b.includes('LIBFLAGS := -dynamiclib'));
  assert.ok(block);
  write('shared.mk', block);
  mkdirSync(join(work, 'lib'));
  write('lib/add.c', 'int add(int a, int b) { return a+b; }\n');
  mk('shared.mk', ['libmylib.dylib']);
  assert.match(run('otool', ['-D', 'libmylib.dylib']), /@rpath\/libmylib\.1\.dylib/);
}
function extract(chapter, slug) {
  const article = readFileSync(new URL(`../src/content/blog/tools/build/gnu-make/chapter${chapter}-${slug}.md`, import.meta.url), 'utf8');
  for (const [,name,body] of article.matchAll(/^```[\w+]+ title="([^"]+)"\n([\s\S]*?)^```/gm)) write(chapter+'/'+name, body);
}
extract('06', 'conditionals');
run(make, ['-C', '06']);
write('06/config.mk', readFileSync(join(work,'06/config.mk'),'utf8')+'\nCFLAGS += -DREVIEW_FLAG=1\n');
assert.match(run(make, ['-C','06']), /-DREVIEW_FLAG=1/);
run(make, ['-C','06','-q']);
extract('07', 'practical');
write('07/Makefile', readFileSync(join(work,'07/Makefile'),'utf8')+'\ninclude test-rules.mk\n');
write('07/tests/test_answer.c', '#include "mylib.h"\nint main(void){return answer()!=ANSWER;}\n');
run(make, ['-C','07','test']);
write('07/include/mylib.h', '#define ANSWER 43\nint answer(void);\n');
assert.match(run(make, ['-C','07','test']), /tests\/test_answer\.c/);
console.log('PASS: dry-run exceptions, command-line precedence, VPATH targets, builtin pattern specificity, PRECIOUS, shared-library identity, config and test-header rebuilds');
