// Exact article RTL, Tcl control-flow doubles, and Linux guest PCI fixtures.
import assert from 'node:assert/strict';
import {mkdirSync,readFileSync,writeFileSync,copyFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {spawnSync} from 'node:child_process';
const work=resolve(process.env.RECIPES_REVIEW_WORK??'/private/tmp/recipes-fpga-pcie-review');
mkdirSync(work,{recursive:true});const put=(n,s)=>writeFileSync(join(work,n),s);
put('commands.log','');
function run(cmd,args,{status=0,env={},cwd=work}={}){
 const r=spawnSync(cmd,args,{cwd,encoding:'utf8',timeout:60000,env:{...process.env,...env},maxBuffer:4000000});
 const out=(r.stdout??'')+(r.stderr??'');writeFileSync(join(work,'commands.log'),`${cmd} ${args.join(' ')}\n${out}\n`,{flag:'a'});
 if(r.error)throw r.error;assert.equal(r.status,status,out);return out;
}
const root='src/content/blog/embedded/modern-recipes/';const articles={};
for(const f of ['part11-01-fpga-basics.md','part11-02-vivado-usage.md','part11-03-pcie-bar.md']){
 const s=articles[f]=readFileSync(root+f,'utf8');
 const old=spawnSync('git',['show','HEAD:'+root+f],{encoding:'utf8'});assert.equal(old.status,0);
 assert.equal(s.split('---')[1],old.stdout.split('---')[1],f+' metadata');
 for(const [,body] of s.matchAll(/^```verilog\n([\s\S]*?)^```/gm)){
  const name=body.match(/module (\w+)/)?.[1];if(name)put(name+'.v',body);
 }
}
put('bram_async.v',readFileSync(join(work,'bram_demo.v'),'utf8').replace('bram_demo','bram_async').replace('        dout <= mem[addr];','').replace('    end\nendmodule','    end\n    always @* dout = mem[addr];\nendmodule'));
put('tb.v',`module tb;
 reg clk=0;always #5 clk=~clk;
 reg a=0,b=0,c=0,d=0;wire y;integer i;lut_demo lut(a,b,c,d,y);
 reg rst=1;reg signed [15:0] ma=0,mb=0;wire signed [39:0] acc;reg signed [39:0] expected=0;
 mac_demo mac(clk,rst,ma,mb,acc);
 reg we=0;reg [11:0] addr=0;reg [7:0] din=0;wire [7:0] dout;bram_demo ram(clk,we,addr,din,dout);
 reg async_in=0;wire sync_out;sync2 sync(clk,async_in,sync_out);
 wire led;blink bl(clk,led);
 reg arst_n=1;wire rst_n;rst_sync rs(clk,arst_n,rst_n);
 initial begin
  #1;arst_n=0;#1;if(rst_n!==0)$fatal(1,"async assert");
  for(i=0;i<16;i=i+1)begin {a,b,c,d}=i[3:0];#1;if(y!==((a&b)|(~c&d)))$fatal(1,"LUT");end
  @(negedge clk);rst=0;ma=-32768;mb=32767;async_in=1;arst_n=1;
  @(posedge clk);expected=expected-40'sd1073709056;#1;
  if(acc!==expected||sync_out!==0||rst_n!==0)$fatal(1,"first edge");
  @(posedge clk);expected=expected-40'sd1073709056;#1;
  if(acc!==expected||sync_out!==1||rst_n!==1)$fatal(1,"second edge");
  @(negedge clk);ma=-1;mb=-1;we=1;addr=4095;din=8'ha5;
  @(posedge clk);expected=expected+1;#1;if(acc!==expected)$fatal(1,"signed MAC");
  @(negedge clk);we=0;@(posedge clk);#1;if(dout!==8'ha5)$fatal(1,"BRAM");
  #2;arst_n=0;#1;if(rst_n!==0)$fatal(1,"reassert");
  @(negedge clk);mac.acc=40'h7fffffffff;ma=1;mb=1;bl.cnt=26'h1ffffff;
  @(posedge clk);#1;if(acc!==40'h8000000000||led!==1)$fatal(1,"MAC wrap/blink rise");
  @(negedge clk);bl.cnt=26'h3ffffff;
  @(posedge clk);#1;if(led!==0)$fatal(1,"blink wrap");
  $display("PASS LUT exhaustive, signed MAC/reset/wrap, BRAM, CDC/reset, blink boundaries");$finish;
 end
endmodule
`);
const modules=['lut_demo','mac_demo','bram_demo','sync2','rst_sync','blink'];
run('iverilog',['-g2012','-s','tb','-o','sim','tb.v',...modules.map(n=>n+'.v')]);
assert.match(run('vvp',['sim']),/PASS LUT/);
for(const name of modules){
 const args=['--lint-only','-Wall','--top-module',name];if(name==='blink')args.push('-Wno-PROCASSINIT');
 run('verilator',[...args,name+'.v']);
}
assert.match(run('verilator',['--lint-only','-Wall','loop_demo.v'],{status:1}),/UNOPTFLAT/);
console.log('PASS exact RTL simulation and targeted Verilator lint');
const vivado=articles['part11-02-vivado-usage.md'];
const build=[...vivado.matchAll(/^```tcl\n([\s\S]*?)^```/gm)].map(m=>m[1]).find(s=>s.startsWith('# build.tcl'));
assert.ok(build);put('build.tcl',build);
put('tcl-double.tcl',`set mode $::env(CASE)
set step ""
proc create_project {args} {file mkdir build/arty_blink.runs/impl_1}
proc add_files {args} {}
proc current_fileset {} {return sources_1}
proc set_property {args} {}
proc get_runs {name} {return $name}
proc launch_runs {name args} {
 global step;set step $args
 if {[lsearch $args write_bitstream]>=0} {
  set f [open build/arty_blink.runs/impl_1/top.bit w];puts $f fixture;close $f
 }
}
proc wait_on_run {args} {}
proc get_property {name obj} {
 global mode step
 if {$name eq "PROGRESS"} {
  if {$mode eq "synthfail" && $obj eq "synth_1"} {return "50%"}
  if {$mode eq "routefail" && [lsearch $step route_design]>=0} {return "80%"}
  if {$mode eq "bitfail" && [lsearch $step write_bitstream]>=0} {return "90%"}
  return "100%"
 }
 if {$name eq "SLACK"} {if {$mode eq $obj} {return -0.01};return 0.1}
 return FAILED
}
proc open_run {args} {}
proc close_design {} {}
proc report_utilization {args} {}
proc report_timing_summary {args} {}
proc check_timing {args} {}
proc report_cdc {args} {}
proc get_clocks {args} {if {$::mode eq "noclock"} {return {}};return sys_clk_pin}
proc get_timing_paths {args} {
 if {$::mode eq "nopath"} {return {}}
 return [lindex $args [expr {[lsearch $args -delay_type]+1}]]
}
source [file join $::env(FIXTURE) build.tcl]
`);
for(const mode of ['pass','synthfail','routefail','max','min','noclock','nopath','bitfail']){
 const cwd=join(work,'tcl-'+mode);mkdirSync(cwd,{recursive:true});
 run('tclsh',[join(work,'tcl-double.tcl')],{cwd,env:{CASE:mode,FIXTURE:work},status:mode==='pass'?0:1});
 assert.equal(spawnSync('test',['-f',join(cwd,'build/top.bit')]).status===0,mode==='pass',mode+' artifact');
}
console.log('PASS Tcl success and seven failure controls; artifacts gated');
const cblocks=[...articles['part11-03-pcie-bar.md'].matchAll(/^```c\n([\s\S]*?)^```/gm)].map(m=>m[1]);
put('edu_bar.c',cblocks.find(s=>s.includes('module_pci_driver')));
put('barmap.c',cblocks.find(s=>s.includes('// barmap.c')));
put('bad_deref.c',cblocks.find(s=>s.includes('bad_read')));
put('Makefile','obj-m += edu_bar.o\n');
put('guest-check.py',`import json,collections
for n in ['lut_demo','bram_demo','bram_async','mac_demo','blink','sync2','rst_sync']:
 d=json.load(open(n+'.json'));c=collections.Counter(v['type'] for v in d['modules'][n]['cells'].values());print(n,dict(c))
 if n=='lut_demo':assert c['LUT4']==1
 if n=='bram_demo':assert c['RAMB36E1']==1
 if n=='bram_async':assert not c['RAMB36E1'] and c['RAM256X1S']==128
 if n=='mac_demo':assert c['DSP48E1']==1 and not c['FDRE']
 if n=='blink':assert c['FDRE']==26 and c['CARRY4']==7
`);
put('pci-check.py',`import pathlib,subprocess
log=open('pci-commands.log','w')
def run(*args,check=True):
 p=subprocess.run(args,text=True,capture_output=True);log.write('$ '+' '.join(args)+'\\n'+p.stdout+p.stderr);log.flush()
 if check:assert p.returncode==0,p.stderr
 return p
devs=[p for p in pathlib.Path('/sys/bus/pci/devices').iterdir() if (p/'vendor').read_text().strip()=='0x1234' and (p/'device').read_text().strip()=='0x11e8']
assert len(devs)==1;p=devs[0];bdf=p.name;assert not (p/'driver').exists()
def cfg(reg,value=None):return run('setpci','-s',bdf,reg if value is None else reg+'='+value).stdout.strip()
command=cfg('COMMAND');bar=cfg('BASE_ADDRESS_0')
try:
 cfg('COMMAND','0000:0002');cfg('BASE_ADDRESS_0','ffffffff');mask=int(cfg('BASE_ADDRESS_0'),16)&0xfffffff0
 assert ((~mask+1)&0xffffffff)==1048576
finally:
 cfg('BASE_ADDRESS_0',bar);cfg('COMMAND',command+':0002')
run('lspci','-s',bdf,'-vv')
try:
 cfg('COMMAND','0002:0002');out=run('./barmap',str(p/'resource0')).stdout
 assert '0x010000ed' in out and '0x35010ff2' in out
finally:cfg('COMMAND',command+':0002')
for i in range(2):
 run('insmod','edu_bar.ko');assert (p/'driver').resolve().name=='edu_bar'
 out=run('dmesg').stdout;assert 'read 0xedcba987' in out
 run('rmmod','edu_bar');assert not (p/'driver').exists()
assert 'edu_bar' not in pathlib.Path('/proc/iomem').read_text()
run('modprobe','vfio-pci')
try:
 (p/'driver_override').write_text('vfio-pci')
 pathlib.Path('/sys/bus/pci/drivers_probe').write_text(bdf)
 assert not (p/'driver').exists()
finally:(p/'driver_override').write_text('\\n')
print('PASS sizing restore, mmap ID/liveness, managed bind/unbind twice, VFIO rejection')
`);
put('guest-run.sh',`#!/bin/sh
set -eu
cd /root/fpga-pcie
uname -a
gcc --version | head -1
yosys -V
iverilog -V 2>&1 | head -1
command -v vivado || true
for m in lut_demo bram_demo bram_async mac_demo blink sync2 rst_sync; do
 yosys -Q -p "read_verilog $m.v; synth_xilinx -family xc7 -top $m; stat; write_json $m.json" > "$m.yosys.log" 2>&1
done
iverilog -g2012 -s tb -o sim tb.v lut_demo.v bram_demo.v mac_demo.v sync2.v rst_sync.v blink.v
vvp sim
python3 guest-check.py
make -C /lib/modules/$(uname -r)/build M=$PWD W=1 C=2 modules > kbuild.log 2>&1
gcc -Wall -Wextra -Werror barmap.c -o barmap
python3 pci-check.py
printf 'obj-m += bad_deref.o\\n' > Makefile
make -C /lib/modules/$(uname -r)/build M=$PWD W=1 C=2 modules > sparse-negative.log 2>&1
grep -q 'cast removes address space' sparse-negative.log
printf 'obj-m += edu_bar.o\\n' > Makefile
echo 'PASS guest synthesis, HDL, PCI mapping, module cleanup, sparse control'
`);
const share='/private/tmp/recipes-linux-guest-20261129/share/fpga-pcie';mkdirSync(share,{recursive:true});
for(const f of [...modules.map(n=>n+'.v'),'bram_async.v','tb.v','edu_bar.c','barmap.c','bad_deref.c','Makefile','guest-run.sh','guest-check.py','pci-check.py'])copyFileSync(join(work,f),join(share,f));
console.log('Guest fixtures: '+share+'; evidence: '+work);

// Board pin assignments are checked against the manufacturer's pinned XDC when available.
const xdc=readFileSync(join(work,'Arty-A7-35-Master.xdc'),'utf8');
for(const [pin,port] of [['E3','CLK100MHZ'],['H5','led[0]'],['J5','led[1]'],['A9','uart_txd_in'],['D10','uart_rxd_out'],['C2','ck_rst']]) {
 assert.ok(xdc.split('\n').some(line=>line.includes('PACKAGE_PIN '+pin)&&line.includes(port)),pin+' '+port);
}
console.log('PASS six XDC pins against Digilent c8644a9');
