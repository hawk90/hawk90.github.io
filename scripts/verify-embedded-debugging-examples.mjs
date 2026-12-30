#!/usr/bin/env node
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';

const defaults = [
    'src/content/blog/tools/debugging/embedded/chapter01-rsp-protocol.md',
    'src/content/blog/tools/debugging/embedded/chapter02-jtag-swd-coresight.md',
    'src/content/blog/tools/debugging/embedded/chapter03-openocd.md',
    'src/content/blog/tools/debugging/embedded/chapter04-jlink.md',
    'src/content/blog/tools/debugging/embedded/chapter05-elf-map.md',
    'src/content/blog/tools/debugging/embedded/chapter06-trace.md',
    'src/content/blog/tools/debugging/embedded/chapter07-rtos-troubleshooting.md',
    'src/content/blog/tools/debugging/embedded/chapter08-cxl-link-debug.md',
    'src/content/blog/tools/debugging/embedded/chapter09-cxl-device-troubleshoot.md',
];
const paths = process.argv.slice(2).length ? process.argv.slice(2) : defaults;
const records = [];
let failures = 0;

function extractNamedBlocks(markdown, path) {
    const lines = markdown.split(/\r?\n/);
    const blocks = [];
    for (let i = 0; i < lines.length; i++) {
        const open = lines[i].match(/^```(\w+).*\btitle="([^"]+)"/);
        if (!open) continue;
        const start = i + 1;
        const body = [];
        i++;
        while (i < lines.length && !/^```\s*$/.test(lines[i])) body.push(lines[i++]);
        assert(i < lines.length, `${path}:${start}: unclosed named code fence`);
        blocks.push({ language: open[1], title: open[2], start, source: `${body.join('\n')}\n` });
    }
    return blocks;
}

function run(command, args, cwd) {
    const result = spawnSync(command, args, { cwd, encoding: 'utf8', timeout: 15000 });
    return { status: result.status, stdout: result.stdout ?? '', stderr: result.stderr ?? '', error: result.error?.message };
}

// Chapters 2 and 3: a Python stand-in for a chip that a real OpenOCD attaches to. The recorded
// transcripts in the posts must equal a fresh run. Set OPENOCD to a 0.12.0 binary.
const benches = {
    'layers.sh': { files: ['fakechip.py', 'fake.cfg', 'z1.py', 'layers.sh'] },
    'cases.sh': { files: ['fakef4.py', 'board.cfg', 'flash-plan.tcl', 'cases.sh'], borrowed: 'fakechip.py' },
};

function outputBlocks(markdown) {
    return [...markdown.matchAll(/^```text\n([\s\S]*?)^```$/gm)].map(match => match[1].trimEnd());
}

function checkBench(name, blocks, markdown) {
    const openocd = process.env.OPENOCD;
    if (!openocd) return { mode: 'openocd-bench', status: 'SKIPPED', output: 'OPENOCD is not set' };
    const temp = mkdtempSync(join(tmpdir(), 'embedded-debug-bench-'));
    const printed = outputBlocks(markdown);
    const execute = (label, command, args) => {
        const result = spawnSync(command, args, { cwd: temp, encoding: 'utf8', timeout: 900000, env: { ...process.env, OPENOCD: openocd } });
        assert.equal(result.status, 0, `${label}: ${result.stderr || result.error}`);
        return result.stdout.trimEnd().replace(/[ \t]+$/gm, '');
    };
    const same = (label, actual) =>
        assert(printed.includes(actual), `${label}: the output in the post differs from this run:\n${actual}`);
    try {
        const { files, borrowed } = benches[name];
        for (const file of files) {
            const block = blocks.find(candidate => candidate.title === file);
            assert(block, `${file} is missing from the post`);
            writeFileSync(join(temp, file), block.source);
        }
        if (borrowed) {
            const chapter2 = readFileSync(resolve(defaults[1]), 'utf8');
            writeFileSync(join(temp, borrowed), extractNamedBlocks(chapter2, defaults[1]).find(block => block.title === borrowed).source);
            const makeImage = markdown.match(/^python3 -c "(.+)"$/m);
            assert(makeImage, 'the command that makes fw.bin is missing from the post');
            execute('fw.bin', 'python3', ['-c', makeImage[1]]);
        } else {
            const command = markdown.match(/^python3 z1\.py (.+)$/m);
            assert(command, 'the z1.py command is missing from the post');
            same('z1.py', execute('z1.py', 'python3', ['z1.py', ...command[1].split(' ')]));
        }
        same(name, execute(name, 'bash', [name]));
        return { mode: 'openocd-bench', status: 'PASS', output: `${files.join(', ')}: the post shows what this run prints` };
    } finally {
        rmSync(temp, { recursive: true, force: true });
    }
}

function check(block, articlePath, markdown) {
    if (block.language === 'python') {
        const result = spawnSync('python3', ['-c', 'import sys; compile(sys.stdin.read(), "example", "exec")'], { encoding: 'utf8', input: block.source });
        assert.equal(result.status, 0, `${block.title}: ${result.stderr || result.error}`);
        if (block.title === 'rle.py') {
            const decoded = spawnSync('python3', ['-I', '-c', block.source], { encoding: 'utf8' });
            assert.equal(decoded.status, 0, `rle.py: ${decoded.stderr || decoded.error}`);
            assert(outputBlocks(markdown).includes(decoded.stdout.trimEnd()), 'rle.py: the output in the post differs from this run');
            return { mode: 'python-execute', output: decoded.stdout.trimEnd() };
        }
        return { mode: 'python-syntax', output: '' };
    }
    if (block.language === 'bash') {
        const result = spawnSync('bash', ['-n'], { encoding: 'utf8', input: block.source });
        assert.equal(result.status, 0, `${block.title}: ${result.stderr || result.error}`);
        return { mode: 'bash-syntax', output: '' };
    }
    if (['fake.cfg', 'board.cfg'].includes(block.title)) return { mode: 'used-by-openocd-bench', output: '' };
    const temp = mkdtempSync(join(tmpdir(), 'embedded-debug-verify-'));
    try {
        if (block.language === 'js' || block.language === 'javascript') {
            const file = join(temp, basename(block.title));
            writeFileSync(file, block.source);
            const result = run(process.execPath, [file], temp);
            assert.equal(result.status, 0, `${block.title}: ${result.stderr || result.error || result.stdout}`);
            const output = result.stdout.replace(/[ \t]+$/gm, '').trimEnd();
            if (block.title === 'wire.mjs')
                assert(outputBlocks(markdown).includes(output), `${block.title}: the output in the post differs from this run:\n${output}`);
            return { mode: 'node-execute', output };
        }
        if (block.language === 'python' && block.title === 'cxl_event_path.py') {
            // Model tree: the OS owns errors, the device signalled, nobody records.
            const host = join(temp, 'sys/devices/0000:0d:00.0');
            const tracing = join(temp, 'sys/kernel/tracing/events/cxl');
            for (const dir of [join(host, 'mem0'), join(temp, 'sys/bus/cxl/devices'), join(temp, 'proc'), tracing]) mkdirSync(dir, { recursive: true });
            symlinkSync(join(host, 'mem0'), join(temp, 'sys/bus/cxl/devices/mem0'));
            // arm64 prints the hwirq number after the per-CPU counts: it must not be counted.
            writeFileSync(join(temp, 'proc/interrupts'), '      CPU0 CPU1\n 60: 3 0 ITS-PCIe-MSIX-0000:0d:00.0 524291 Edge 0000:0d:00.0\n');
            for (const event of ['cxl_general_media', 'cxl_dram', 'cxl_memory_module', 'cxl_generic_event']) {
                mkdirSync(join(tracing, event));
                writeFileSync(join(tracing, event, 'enable'), '0\n');
            }
            writeFileSync(join(temp, 'sys/kernel/tracing/tracing_on'), '1\n');
            const boot = join(temp, 'boot.txt');
            writeFileSync(boot, 'acpi ACPI0016:00: _OSC: OS now controls [CXLMemErrorReporting]\n');
            const file = join(temp, block.title);
            writeFileSync(file, block.source);
            const result = run('python3', ['-I', file, boot, temp], temp);
            assert.equal(result.status, 0, result.stderr || result.error);
            assert(readFileSync(articlePath, 'utf8').includes(`\`\`\`text\n${result.stdout}\`\`\``), `${block.title}: printed output differs\n${result.stdout}`);
            return { mode: 'python-model-tree', output: result.stdout.trim() };
        }
        if (block.language === 'tcl') {
            const wrapper = `
set ::events {}
proc reset {args} { lappend ::events "reset:[join $args { }]" }
proc program {args} {
  lappend ::events "program:[join $args { }]"
  if {[info exists ::fail_program] && $::fail_program} { error "mock verify failure" }
}
proc echo {args} { lappend ::events "echo:[join $args { }]" }
`;
            const call = 'flash_verified firmware.elf';
            const happy = `${wrapper}\n${block.source}\n${call}\nif {$::events ne {{program:firmware.elf verify} reset:run {echo:verified, reset sent: firmware.elf}}} { puts stderr "unexpected call sequence: $::events"; exit 2 }\n`;
            let result = spawnSync('tclsh', ['-'], { cwd: temp, encoding: 'utf8', input: happy, timeout: 15000 });
            assert.equal(result.status, 0, `${block.title} success path: ${result.stderr || result.error || result.stdout}`);
            const failure = `${wrapper}\nset ::fail_program 1\n${block.source}\nif {![catch {${call}} message]} { puts stderr "expected program failure"; exit 3 }\nif {[lsearch -exact $::events reset:run] >= 0} { puts stderr "reset run followed failed program"; exit 4 }\n`;
            result = spawnSync('tclsh', ['-'], { cwd: temp, encoding: 'utf8', input: failure, timeout: 15000 });
            assert.equal(result.status, 0, `${block.title} failure path: ${result.stderr || result.error || result.stdout}`);
            return { mode: 'tcl-mock-success-and-failure', output: 'program success reaches reset run; program failure does not' };
        }
        throw new Error(`Unsupported named example language: ${block.language} in ${articlePath}`);
    } finally {
        rmSync(temp, { recursive: true, force: true });
    }
}

for (const inputPath of paths) {
    const path = resolve(inputPath);
    const markdown = readFileSync(path, 'utf8');
    const blocks = extractNamedBlocks(markdown, inputPath);
    const article = { path: inputPath, namedExamples: [] };
    for (const block of blocks) {
        try {
            article.namedExamples.push({ title: block.title, line: block.start, ...check(block, inputPath, markdown), status: 'PASS' });
        } catch (error) {
            failures++;
            article.namedExamples.push({ title: block.title, line: block.start, status: 'FAIL', error: error.message });
        }
    }
    const bench = Object.keys(benches).find(name => blocks.some(block => block.title === name));
    if (bench) {
        try {
            article.bench = checkBench(bench, blocks, markdown);
        } catch (error) {
            failures++;
            article.bench = { status: 'FAIL', error: error.message };
        }
    }
    if (!blocks.length) article.namedExamplesStatus = 'NO_NAMED_EXECUTABLE_BLOCK';
    records.push(article);
}

const output = { verifier: 'scripts/verify-embedded-debugging-examples.mjs', articles: records, failures };
process.stdout.write(`${JSON.stringify(output, null, 2)}\n`);
if (failures) process.exitCode = 1;
