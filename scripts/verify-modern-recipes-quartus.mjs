import assert from 'node:assert/strict';
import {readFileSync, writeFileSync, mkdirSync} from 'node:fs';
import {resolve, join} from 'node:path';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';

// Real RTL simulation/lint; Tcl control-flow doubles, never Quartus emulation.
const file='src/content/blog/embedded/modern-recipes/part11-14-intel-quartus.md';
const article=readFileSync(file,'utf8');
const work=resolve(process.env.QUARTUS_WORK??`/private/tmp/modern-quartus-${Date.now()}`);
mkdirSync(work,{recursive:true});
const put=(name,s)=>writeFileSync(join(work,name),s);
const sources={};
for(const name of ['top.sv','top_tb.sv','top.sdc','project.tcl']){
 const m=[...article.matchAll(/^```\w+ title="([^"]+)"\n([\s\S]*?)^```/gm)].find(m=>m[1]===name);
 assert.ok(m,`Missing ${name}`);sources[name]=m[2];put(name,m[2]);
}
const commands=[];
function run(args,expected=0,env={}){
 const r=spawnSync(args[0],args.slice(1),{cwd:work,env:{...process.env,...env},encoding:'utf8',timeout:30000,maxBuffer:4*1024*1024});
 const output=(r.stdout??'')+(r.stderr??'');commands.push({args,expected,status:r.status,output});put('commands.json',JSON.stringify(commands,null,2)+'\n');
 assert.equal(r.status,expected,`${args.join(' ')}\n${r.error??''}\n${output}`);return output;
}
const versions={iverilog:run(['iverilog','-V']).split('\n')[0],verilator:run(['verilator','--version']).trim()};
const simulations=[];
for(const divisor of [1,3,100,257]){
 run(['iverilog','-g2012','-Wall','-s','top_tb',`-Ptop_tb.DIVISOR=${divisor}`,'-o',`tb-${divisor}`,'top.sv','top_tb.sv']);
 const output=run(['vvp',`tb-${divisor}`]);assert.ok(output.includes(`PASS DIVISOR=${divisor} reset/boundary/wrap`));simulations.push({divisor,output});
 run(['verilator','--lint-only','-Wall','--top-module','top',`-GDIVISOR=${divisor}`,'top.sv']);
}
put('mutant.sv',sources['top.sv'].replace("COUNT_BITS'(DIVISOR - 1)","COUNT_BITS'(DIVISOR - 2)"));
assert.notEqual(readFileSync(join(work,'mutant.sv'),'utf8'),sources['top.sv']);
run(['iverilog','-g2012','-s','top_tb','-o','mutant','mutant.sv','top_tb.sv']);
const mutation=run(['vvp','mutant'],1);assert.ok(mutation.includes('cycles='));
put('tcl-check.tcl',`set mode [lindex $argv 0]
set root [file dirname [info script]]
set path [file join $root "case-$mode"]
file mkdir $path
foreach f {top.sv top.sdc project.tcl} {file copy -force [file join $root $f] [file join $path $f]}
if {$mode eq "missing_sdc"} {file delete [file join $path top.sdc]}
if {$mode eq "existing"} {close [open [file join $path counter_lab.qpf] w]}
if {$mode eq "bad_port" || $mode eq "no_clock"} {
 set f [open [file join $path top.sdc] w]
 if {$mode eq "bad_port"} {puts $f {create_clock -name clk_50 -period 20.000 [get_ports wrong_clk]}}
 close $f
}
set ::env(QUARTUS_FAMILY) fixture_family
set ::env(QUARTUS_DEVICE) fixture_device
if {$mode eq "missing_device"} {unset ::env(QUARTUS_DEVICE)}
package provide ::quartus::project 1.0
set assignments [dict create]
set events {}
set clocks {}
proc project_new {name} {
 if {$name ne "counter_lab"} {error "wrong project"}
 lappend ::events project_new
}
proc set_global_assignment {flag name value} {
 if {$flag ne "-name"} {error "wrong assignment syntax"}
 dict set ::assignments $name $value
}
proc get_ports {pattern} {
 if {$pattern ne "clk_50"} {error "unknown clock port: $pattern"}
 return $pattern
}
proc create_clock {args} {
 if {[llength $args] != 5 || [lindex $args 0] ne "-name" || [lindex $args 1] ne "clk_50" || [lindex $args 2] ne "-period" || [lindex $args 3] != 20.0 || [lindex $args 4] ne "clk_50"} {error "unexpected base clock"}
 lappend ::clocks clk_50
}
proc export_assignments {} {
 foreach {key expected} {FAMILY fixture_family DEVICE fixture_device TOP_LEVEL_ENTITY top SYSTEMVERILOG_FILE top.sv SDC_FILE top.sdc} {
  if {![dict exists $::assignments $key] || [dict get $::assignments $key] ne $expected} {error "wrong assignment: $key"}
 }
 source [dict get $::assignments SDC_FILE]
 if {[llength $::clocks] != 1} {error "missing base clock"}
 lappend ::events export_assignments
}
proc project_close {} {lappend ::events project_close}
if {[catch {source [file join $path project.tcl]} msg]} {
 puts "REJECT $mode: $msg"
 exit 1
}
if {$::events ne {project_new export_assignments project_close}} {error "wrong project lifecycle"}
puts "PASS $mode Tcl=[info patchlevel] assignments=5 clock=20.000"
`);
const tclCases=[];
const markers={missing_device:'set QUARTUS_DEVICE',missing_sdc:'missing source: top.sdc',existing:'project already exists',bad_port:'unknown clock port',no_clock:'missing base clock'};
for(const name of ['ok',...Object.keys(markers)]){
 const output=run(['tclsh','tcl-check.tcl',name],name==='ok'?0:1);
 assert.ok(output.includes(name==='ok'?'PASS ok':markers[name]));tclCases.push({name,output});
}
const report={status:'PASS',file,sha256:createHash('sha256').update(article).digest('hex'),work,versions,simulations,mutation,tclCases,commandCount:commands.length,quartusExecuted:false,limits:['No synthesis, placement, routing, vendor timing or device programming','Tcl doubles validate branching/manifest/limited SDC contract only, not Quartus API acceptance or device support','Testbench models ideal clock/reset; no physical metastability, button bounce or board I/O']};
put('report.json',JSON.stringify(report,null,2)+'\n');
console.log(JSON.stringify(report,null,2));
