#!/usr/bin/env node
// Runs the Python model printed in Industrial Ethernet Ch 9 and compares its output with the post,
// checks the shell examples, and compiles two unchanged functions of Linux v6.12 sch_taprio.c.
// LINUX_ARTICLE_SOURCE must point at a Linux v6.12 tree.
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';

const post = process.argv[2] ?? 'src/content/blog/embedded/protocols/industrial-ethernet/chapter09-tsn-scheduling.md';
const kernel = process.env.LINUX_ARTICLE_SOURCE ?? join(homedir(), 'Workspaces/code-review-sources/linux-v6.12');
const article = readFileSync(post, 'utf8');
const work = mkdtempSync(join(tmpdir(), 'tsn-schedule-'));

function run(command, args) {
    const result = spawnSync(command, args, { cwd: work, encoding: 'utf8', timeout: 60000 });
    if (result.error) throw result.error;
    assert.equal(result.status, 0, `${command} ${args.join(' ')}: ${result.stderr || result.stdout}`);
    return result.stdout;
}

function block(language, title) {
    const found = [...article.matchAll(new RegExp(`^\`\`\`${language} title="([^"]+)"\\n([\\s\\S]*?)^\`\`\``, 'gm'))]
        .find(match => match[1] === title);
    assert.ok(found, `${title} is missing from the post`);
    return found[2];
}

function kernelFunction(source, signature) {
    const first = source.indexOf(signature);
    assert.ok(first >= 0, `${signature} not found`);
    return source.slice(first, source.indexOf('\n}\n', first) + 3);
}

try {
    writeFileSync(join(work, 'tsn_port.py'), block('python', 'tsn_port.py'));
    let runs = 0;
    for (const [, text] of article.matchAll(/^```text\n([\s\S]*?)^```$/gm)) {
        if (!text.startsWith('$ python3 tsn_port.py')) continue;
        for (const part of text.split(/^\$ /m).slice(1)) {
            const [command, ...lines] = part.trimEnd().split('\n');
            const actual = run('python3', command.split(' ').slice(1)).trimEnd();
            assert.equal(actual, lines.join('\n'), `"${command}" prints something else`);
            runs++;
        }
    }
    assert.ok(runs >= 10, `only ${runs} model runs found in the post`);
    // Handing every frame over at once must let TC0 run past the guard band; one frame at a time must not.
    const burst = run('python3', ['tsn_port.py', 'burst', '--ready', '5', '--stab', '24']);
    assert.match(burst, /^frame by frame +TC0: +1 of 10 pass, +0 ns/m);
    assert.match(burst, /^all at once +TC0: 10 of 10 pass, +93360 ns/m);

    for (const name of ['taprio-shifted.sh', 'etf-with-delay-margin.sh']) {
        const shell = block('bash', name);
        writeFileSync(join(work, name), shell);
        run('bash', ['-n', name]);
        const entries = [...shell.matchAll(/sched-entry S ([0-9a-f]+) (\d+)/g)].map(match => [match[1], Number(match[2])]);
        assert.deepEqual(entries, [['02', 12000], ['01', 972000], ['00', 16000]], `${name}: schedule`);
        assert.match(shell, /stab overhead 24 taprio/);
        const delay = shell.match(/txtime-delay (\d+)/);
        if (delay) {
            assert.ok(Number(delay[1]) > Number(shell.match(/delta (\d+)/)[1]), `${name}: txtime-delay must exceed delta`);
            assert.ok(Number(shell.match(/base-time (\d+)/)[1]) >= 80000 + Number(delay[1]), `${name}: the window opens before ready + txtime-delay`);
            assert.match(shell, /for class in 100:1 100:2;/, `${name}: every class needs ETF`);
        }
    }

    const source = readFileSync(join(kernel, 'net/sched/sch_taprio.c'), 'utf8');
    for (const message of ["The 'clockid' cannot be specified for full offload", 'Device does not have a PTP clock',
        'TXTIME_ASSIST and FULL_OFFLOAD are mutually exclusive', "Changing 'flags' of a running schedule is not supported",
        "Specifying a 'clockid' is mandatory", 'txtime-delay can only be set when txtime-assist mode is enabled',
        'Multi-queue device is required']) assert.ok(source.includes(message), message);

    assert.match(kernelFunction(source, 'static struct sk_buff *taprio_dequeue_from_txq('),
        /if \(TXTIME_ASSIST_IS_ENABLED\(q->flags\)\)\s+goto skip_peek_checks;/);

    writeFileSync(join(work, 'start.c'), `#include <assert.h>
#include <errno.h>
#include <stdbool.h>
#include <stdint.h>
typedef int64_t ktime_t; typedef int64_t s64;
struct taprio_sched { int64_t now; };
struct Qdisc { struct taprio_sched q; };
struct sched_gate_list { int64_t base_time, cycle_time; };
struct sched_entry { ktime_t gate_close_time[2]; };
#define qdisc_priv(s) (&(s)->q)
#define sched_base_time(s) ((s)->base_time)
#define taprio_get_time(q) ((q)->now)
#define ktime_after(a, b) ((a) > (b))
#define ktime_before(a, b) ((a) < (b))
#define WARN_ON(x) (x)
#define div64_s64(a, b) ((a) / (b))
#define ktime_sub_ns(a, b) ((a) - (b))
#define ktime_add_ns(a, b) ((a) + (b))
${kernelFunction(source, 'static int taprio_get_start_time(')}
${kernelFunction(source, 'static bool taprio_entry_allows_tx(')}
int main(void) {
    struct Qdisc q = {0};
    struct sched_gate_list s = {80000, 1000000};
    int64_t start = 0;
    for (int64_t now = 80000; now < 5000000; now += 100) {
        q.q.now = now;
        assert(taprio_get_start_time(&q, &s, &start) == 0);
        assert(start > now && start - now <= 1000000 && start % 1000000 == 80000);
    }
    q.q.now = 0; s.base_time = 10000000;
    assert(taprio_get_start_time(&q, &s, &start) == 0 && start == 10000000);
    struct sched_entry e = {{12000, 0}};
    assert(taprio_entry_allows_tx(11999, &e, 0) && !taprio_entry_allows_tx(12000, &e, 0));
}
`);
    run('clang', ['-std=c11', '-Wall', '-Wextra', '-Werror', '-fsanitize=address,undefined', 'start.c', '-o', 'start']);
    run('./start', []);
    console.log(JSON.stringify({
        status: 'PASS', modelRuns: runs,
        checks: ['model output equals the post', 'shell syntax, schedule and txtime-delay > delta', 'kernel start time and admission rule'],
        limits: 'No qdisc is configured here; no NIC, PHC, driver offload or wire capture.',
    }, null, 2));
} finally {
    rmSync(work, { recursive: true, force: true });
}
