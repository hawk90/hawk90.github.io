#!/usr/bin/env node
// Runs the two Python programs of Industrial Ethernet chapter 7 and compares every verdict with
// the receive and timer functions of p-net public/v1.0.4, compiled unchanged around small stubs.
import assert from 'node:assert/strict';
import {readFileSync, writeFileSync, mkdtempSync, rmSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import {homedir, tmpdir} from 'node:os';
import {join} from 'node:path';

const src = process.env.PNET_ARTICLE_SOURCE || join(homedir(), 'Workspaces/code-review-sources/p-net-v1.0.4');
const article = readFileSync('src/content/blog/embedded/protocols/industrial-ethernet/chapter07-profinet-io.md', 'utf8');
const work = mkdtempSync(join(tmpdir(), 'profinet-io-'));
const run = (cmd, args, status = 0) => {
  const r = spawnSync(cmd, args, {encoding: 'utf8', timeout: 60000, cwd: work});
  if (r.error) throw r.error;
  assert.equal(r.status, status, `${cmd} ${args.join(' ')}\n${r.stderr}${r.stdout}`);
  return r.stdout;
};
assert.equal(run('git', ['-C', src, 'rev-parse', 'HEAD']).trim(), '1c3b0b435b2ee2c6cea86849c14ee98f6ee579f1');
for (const name of ['rtwatch.py', 'mkcap.py']) {
  const m = article.match(new RegExp('^```python title="' + name + '"\\n([\\s\\S]*?)^```$', 'm'));
  assert.ok(m, name);
  writeFileSync(join(work, name), m[1]);
}

const source = file => readFileSync(join(src, file), 'utf8');
function cfun(text, name) {
  const start = text.search(new RegExp(`^(static )?(int|void) ${name} \\(`, 'm'));
  assert.ok(start >= 0, name);
  let end = text.indexOf('{', start) + 1;
  for (let depth = 1; depth; end++) depth += {'{': 1, '}': -1}[text[end]] || 0;
  return text.slice(start, end) + '\n';
}
const stub = String.raw`#include <stdint.h>
#include <stdbool.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#define LOG_DEBUG(...)
#define LOG_ERROR(...)
#define PNET_ERROR_CODE_1_RTA_ERR_CLS_PROTOCOL 1
#define PNET_ERROR_CODE_2_ABORT_AR_CONSUMER_DHT_EXPIRED 5
#define PNET_ERROR_CODE_1_CPM 2
#define PNET_ERROR_CODE_2_CPM_INVALID 3
#define PNET_ERROR_CODE_2_CPM_INVALID_STATE 4
enum { PF_CPM_STATE_W_START, PF_CPM_STATE_FRUN, PF_CPM_STATE_RUN };
enum { PF_PARSE_OK, PF_PARSE_ERROR };
typedef struct { uint8_t a[6]; } pnet_ethaddr_t;
typedef struct { void * payload; uint16_t len; } pnal_buf_t;
typedef struct { int unused; } pnet_t;
typedef struct { bool is_big_endian; const uint8_t * p_buf; uint16_t len; int result; } pf_get_info_t;
typedef struct { int err_cls, err_code; } pf_ar_t;
typedef struct { int state; uint32_t dht, data_hold_factor, control_interval, recv_cnt, free_cnt, errcnt, errline, max_exec;
  bool ci_running; int ci_timeout; int32_t cycle; uint8_t data_status; uint16_t buffer_length, buffer_pos, frame_id_pos; pnet_ethaddr_t sa; } pf_cpm_t;
typedef struct { pf_ar_t * p_ar; uint32_t crep; pf_cpm_t cpm; } pf_iocr_t;
static int stopped;
static uint32_t os_get_current_time_us (void) { return 0; }
static void pf_scheduler_reset_handle (int * h) { (void)h; }
static int pf_scheduler_add (pnet_t * n, uint32_t d, void (*f) (pnet_t *, void *, uint32_t), void * a, int * h) { (void)n; (void)d; (void)f; (void)a; (void)h; return 0; }
static void pf_cpm_state_ind (pnet_t * n, pf_ar_t * a, uint32_t c, bool start) { (void)n; (void)a; (void)c; if (!start) stopped = 1; }
static void pf_cmsu_cpm_error_ind (pnet_t * n, pf_ar_t * a, int c, int e) { (void)n; (void)a; (void)c; (void)e; }
static void pf_cpm_set_state (pf_cpm_t * c, int s) { c->state = s; }
static uint16_t pf_get_uint16 (pf_get_info_t * i, uint16_t * p) { uint16_t v = i->p_buf[*p] * 256 + i->p_buf[*p + 1]; *p += 2; return v; }
static uint8_t pf_get_byte (pf_get_info_t * i, uint16_t * p) { return i->p_buf[(*p)++]; }
static void pf_cpm_put_buf (pnet_t * n, pf_cpm_t * c, pnal_buf_t ** b) { (void)n; (void)c; (void)b; }
static int pf_cmio_cpm_new_data_ind (pf_ar_t * a, uint32_t c, bool n) { (void)a; (void)c; (void)n; return 0; }
static void pf_fspm_data_status_changed (pnet_t * n, pf_ar_t * a, pf_iocr_t * i, uint8_t c, uint8_t d) { (void)n; (void)a; (void)i; (void)c; (void)d; }
static void pnal_buf_free (pnal_buf_t * b) { (void)b; }
`;
const main = String.raw`int main (int argc, char ** argv)
{
   (void)argc;
   uint32_t factor = strtoul (argv[2], 0, 0), tick = strtoul (argv[3], 0, 0), h[4];
   pnet_t net; pf_ar_t ar = {0}; pf_iocr_t io = {.p_ar = &ar}; static uint8_t raw[2000];
   memcpy (io.cpm.sa.a, "\2\0\0\0\0\1", 6);
   io.cpm.state = PF_CPM_STATE_FRUN; io.cpm.data_hold_factor = factor; io.cpm.ci_running = true; io.cpm.cycle = -1;
   io.cpm.buffer_length = 16 + 40 + 4;
   FILE * f = fopen (argv[1], "rb"); fseek (f, 24, SEEK_SET);
   while (fread (h, 4, 4, f) == 4) {
      uint32_t t = h[0] * 1000000 + h[1];
      if (fread (raw, 1, h[2], f) != h[2]) return 2;
      for (; tick < t && !stopped; tick += 1000) { pf_cpm_control_interval_expired (&net, &io, tick); if (stopped) { printf ("abort %u\n", tick); return 0; } }
      pnal_buf_t b = {raw, h[2]};
      pf_cpm_c_data_ind (&net, 0xC000, &b, 14, &io);
   }
   puts ("holds"); return 0;
}
`;
const cpm = source('src/common/pf_cpm.c');
const driver = source('src/common/pf_cpm_driver_sw.c');
writeFileSync(join(work, 'pnet.c'), stub + cfun(cpm, 'pf_cpm_check_cycle') + cfun(cpm, 'pf_cpm_check_src_addr') +
  cfun(driver, 'pf_cpm_control_interval_expired') + cfun(driver, 'pf_cpm_c_data_ind') + main);
run('clang', ['-std=c11', '-Wall', '-Wno-unused', '-fsanitize=address,undefined', 'pnet.c', '-o', 'pnet']);

run('python3', ['mkcap.py', 'cap']);
const watch = (name, factor, status) =>
  run('python3', ['rtwatch.py', `cap/${name}.pcap`, '02:00:00:00:00:01', '0xc000', '32', '1', String(factor), '40'], status);
let printed = '';
for (const [name, holds] of Object.entries({good: 1, lost2: 1, lost3: 0, ring: 0, invalid: 0, frozen: 0, restart: 0})) {
  printed += `== ${name}\n${watch(name, 3, holds ? 0 : 1)}`;
  for (const phase of [1, 500, 999]) {
    const got = run(join(work, 'pnet'), [`cap/${name}.pcap`, '3', String(phase)]).trim();
    assert.equal(got, holds ? 'holds' : `abort ${102000 + phase}`, `${name} phase ${phase}`);
  }
}
assert.ok(article.includes(printed), 'printed table differs from the article');
for (const factor of [149, 150, 151, 200]) {
  const holds = factor > 150;
  const out = watch('ring', factor, holds ? 0 : 1);
  assert.equal(run(join(work, 'pnet'), ['cap/ring.pcap', String(factor), '500']).startsWith('holds'), holds);
  if (factor === 200) assert.ok(article.includes(out));
}
for (const [file, pattern] of [
  ['src/common/pf_dcp.c', /PF_DCP_ID_REQ_FRAME_ID\s+0xfefe/i], ['src/common/pf_alarm.c', /0xfc01/i],
  ['src/common/pf_alarm.c', /0xfe01/i], ['src/device/pf_cmdev.c', /1920000/], ['README.md', /No MRP support/],
]) assert.match(source(file), pattern);
rmSync(work, {recursive: true});
console.log('PASS: article output, 7 captures x 3 timer phases and 4 hold factors agree with p-net v1.0.4');
console.log('NOT RUN: complete p-net stack, PLC connection, real capture, MRP recovery');
