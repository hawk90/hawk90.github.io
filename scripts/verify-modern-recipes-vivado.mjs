// Runs the code of part11-02 exactly as printed: simulation counts, the build.tcl
// control flow with a Tcl double, and (optionally) the open FPGA flow.
//   node scripts/verify-modern-recipes-vivado.mjs
//   OPENXC7=/path/to/openxc7 YOSYS=yosys node scripts/verify-modern-recipes-vivado.mjs
//   DIGILENT_XDC=/path/to/Arty-A7-35-Master.xdc also compares the pins.
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

const post = readFileSync('src/content/blog/embedded/modern-recipes/part11-02-vivado-usage.md', 'utf8');
const work = mkdtempSync(join(tmpdir(), 'recipes-vivado-'));
const titled = {};
for (const [, name, body] of post.matchAll(/^```\w+ title="([^"]+)"\n([\s\S]*?)^```/gm)) {
  titled[name] = body;
  writeFileSync(join(work, name), body);
}
for (const name of ['meter.v', 'meter_tb.v', 'arty.xdc', 'build.tcl']) assert.ok(titled[name], name);

function run(cmd, args, {cwd = work, env = {}, status = 0} = {}) {
  const r = spawnSync(cmd, args, {cwd, encoding: 'utf8', timeout: 600000, maxBuffer: 1 << 26, env: {...process.env, ...env}});
  if (r.error) throw r.error;
  const out = r.stdout + r.stderr;
  assert.equal(r.status, status, `${cmd} ${args.join(' ')}\n${out}`);
  return out;
}

// 1. The printed commands give the printed output.
const [, commands, expected] = post.match(/^```bash\n(D=[\s\S]*?)^```\n+^```text\n([\s\S]*?)^```/m);
assert.equal(run('bash', ['-ec', commands]), expected);
console.log('PASS simulation: 6 cases match the post');

// 2. build.tcl stops in every failure case. No Vivado command is executed.
const double = `
set mode $::env(CASE); set step ""; set checks {}
foreach c {add_files open_run close_design report_utilization report_timing_summary check_timing report_cdc report_io set_property} {proc $c {args} {}}
proc create_project {args} {file mkdir build/pulse_meter.runs/impl_1}
proc current_fileset {} {return sources_1}
proc get_runs {name} {return $name}
proc wait_on_runs {args} {}
proc launch_runs {name args} {
  set ::step $args
  if {"write_bitstream" in $args} {close [open build/pulse_meter.runs/impl_1/top.bit w]}
}
proc report_methodology {args} {set ::checks [dict get $args -checks]}
proc get_methodology_violations {args} {
  set found {TIMING-18#1}                                   ;# another finding must not stop the build
  if {$::mode eq "noclock" && "TIMING-17" in $::checks} {lappend found TIMING-17#1}
  return [lsearch -all -inline -glob $found [lindex $args end]]
}
proc get_clocks {args} {if {$::mode eq "noname"} {return {}}; return sys_clk}
proc get_property {name obj} {
  switch $name {
    PROGRESS {
      if {$::mode eq "synthfail" && $obj eq "synth_1"} {return 50%}
      if {$::mode eq "routefail" && "route_design" in $::step} {return 80%}
      if {$::mode eq "bitfail" && "write_bitstream" in $::step} {return 90%}
      return 100%
    }
    PERIOD {if {$::mode eq "period"} {return 100.0}; return 10.000}
    SLACK {if {$::mode eq $obj} {return -0.01}; return 0.1}
    default {return FAILED}
  }
}
proc get_timing_paths {args} {
  if {$::mode eq "nopath"} {return {}}
  return [lindex $args [expr {[lsearch $args -delay_type] + 1}]]
}
source [file join $::env(FIXTURE) $::env(SCRIPT)]
`;
writeFileSync(join(work, 'double.tcl'), double);
const unchecked = titled['build.tcl'].replace(/^ {4}if \{\[get_property PROGRESS[\s\S]*?^ {4}\}\n/m, '');
assert.notEqual(unchecked, titled['build.tcl']);
writeFileSync(join(work, 'unchecked.tcl'), unchecked);

function build(mode, script = 'build.tcl') {
  const cwd = join(work, `${script}-${mode}`);
  mkdirSync(join(cwd, 'build'), {recursive: true});
  writeFileSync(join(cwd, 'build/top.bit'), 'stale');       // left by an earlier build
  const ok = mode === 'pass' || script !== 'build.tcl';
  const out = run('tclsh', [join(work, 'double.tcl')], {cwd, env: {CASE: mode, FIXTURE: work, SCRIPT: script}, status: ok ? 0 : 1});
  assert.equal(existsSync(join(cwd, 'build/top.bit')), ok, `${mode}: top.bit`);
  return out;
}
const failures = {
  synthfail: /synth_1 failed/, routefail: /impl_1 failed/, bitfail: /impl_1 failed/,
  noclock: /registers without a clock/, noname: /sys_clk is missing/, period: /not 10 ns/,
  nopath: /no max timing paths/, max: /max timing violation/, min: /min timing violation/,
};
build('pass');
for (const [mode, message] of Object.entries(failures)) assert.match(build(mode), message);
build('synthfail', 'unchecked.tcl');                         // without PROGRESS the failure goes unnoticed
console.log(`PASS build.tcl: success and ${Object.keys(failures).length} failure cases; the PROGRESS check is what stops a failed run`);

// 3. Pins against Digilent's file.
if (process.env.DIGILENT_XDC) {
  const master = readFileSync(process.env.DIGILENT_XDC, 'utf8');
  for (const [pin, port] of [['E3', 'CLK100MHZ'], ['G13', 'ja[0]'], ['H5', 'led[0]'], ['J5', 'led[1]'], ['A9', 'uart_txd_in']]) {
    assert.ok(master.split('\n').some((l) => new RegExp(`PACKAGE_PIN ${pin}\\s`).test(l) && l.includes(port)), `${pin} ${port}`);
  }
  console.log('PASS pins');
} else console.log('SKIP pins: set DIGILENT_XDC');

// 4. The MHz table, with the open flow.
if (process.env.OPENXC7) {
  const xdc = titled['arty.xdc'];
  const files = {
    pins: xdc.split('\n').filter((l) => !/^(create_clock|set_false_path)/.test(l)).join('\n'),
    clock: xdc, slow: xdc.replace('-period 10.000', '-period 100.000'),
    wrongpin: xdc.replace('G13', 'A9'), nopin: xdc.split('\n').filter((l) => !l.includes(' J5 ')).join('\n'),
  };
  for (const [name, text] of Object.entries(files)) writeFileSync(join(work, `${name}.xdc`), text);
  for (const [serial, sync] of [[0, 0], [1, 0], [1, 1]]) {
    run(process.env.YOSYS ?? 'yosys', ['-q', '-p', `read_verilog meter.v; chparam -set SERIAL ${serial} -set SYNC ${sync} top; synth_xilinx -arch xc7 -top top; write_json m${serial}${sync}.json`]);
  }
  const rows = [...post.matchAll(/^\| ([01]) \| ([01]) \| [^|]+ \| ([\d.]+ MHz \((PASS|FAIL) at [\d.]+ MHz\)) \|$/gm)];
  const order = ['pins', 'clock', 'slow', 'clock', 'clock', 'wrongpin'];
  assert.equal(rows.length, order.length);
  const route = (json, file, status) => run(join(process.env.OPENXC7, 'bin/nextpnr-xilinx'),
    ['--device', 'xc7a35tcsg324-1', '--json', json, '-o', `xdc=${file}.xdc`, '-o', 'fasm=out.fasm'], {status});
  rows.forEach(([, serial, sync, result, verdict], i) => {
    const out = route(`m${serial}${sync}.json`, order[i], verdict === 'PASS' ? 0 : 1);
    assert.ok(out.includes(result), `${order[i]}: ${result}`);
  });
  assert.match(route('m11.json', 'nopin', 125), /unconstrained IO not supported/);
  console.log('PASS open flow: 6 results match the post, a missing pin stops the build');
} else console.log('SKIP open flow: set OPENXC7');
