import assert from 'node:assert/strict';
import {spawn,spawnSync} from 'node:child_process';
import {readFileSync,writeFileSync,mkdirSync,existsSync} from 'node:fs';
import {resolve,join} from 'node:path';
const lab=resolve(process.env.MODERN_A_GUEST_WORK??`/private/tmp/modern-lvds-cortex-20261202/linux-${Date.now()}`);mkdirSync(lab,{recursive:true});
const write=(n,s)=>writeFileSync(join(lab,n),s),source='src/content/blog/embedded/modern-recipes/part2-02-cortex-a-comparison.md';
const text=readFileSync(source,'utf8'),snippet=[...text.matchAll(/^```c\n([\s\S]*?)^```/gm)].find(x=>x[1].includes('pin_range'));assert.ok(snippet);write('pin.c',snippet[1]);
write('pin-tests.c',String.raw`#define main article_main
#include "pin.c"
#undef main
int main(void){int cases=0;int ranges[][2]={{-1,0},{0,CPU_SETSIZE},{3,2},{CPU_SETSIZE,CPU_SETSIZE}};for(unsigned i=0;i<4;i++){if(pin_range(ranges[i][0],ranges[i][1])!=EINVAL)return 1;++cases;}printf("AFFINITY_ARGUMENT_PASS cases=%d\n",cases);return 0;}
`);
write('arm32.s',`.syntax unified\n.arch armv7-a\n.arm\n.global _start\n_start:\n mov r0, #42\n mov r7, #1\n svc #0\n`);
const arm=spawnSync('arm-none-eabi-gcc',['-mcpu=cortex-a7','-marm','-nostdlib','-static','-Wl,-e,_start,-Ttext=0x10000,-z,max-page-size=65536','arm32.s','-o','arm32.elf'],{cwd:lab,encoding:'utf8'});assert.equal(arm.status,0,arm.stderr);write('cross-build.log',arm.stdout+arm.stderr);
write('run.py',String.raw`import subprocess,json,re,os,pathlib,hashlib
root=pathlib.Path(__file__).resolve().parent
os.chdir(root);records=[]
def run(args,expected=0):
 p=subprocess.run(args,text=True,capture_output=True,timeout=90);r=dict(command=args,status=p.returncode,expectedStatus=expected,output=p.stdout+p.stderr);records.append(r);(root/'commands.json').write_text(json.dumps(records,indent=2)+'\n');assert p.returncode==expected,r;return p.stdout
run(['uname','-a']);run(['gcc','--version']);run(['lscpu']);run(['getconf','PAGESIZE'])
run(['gcc','-O2','-g','-Wall','-Wextra','-Werror','-pthread','pin.c','-o','pin'])
run(['gcc','-O1','-g','-Wall','-Wextra','-Werror','-fsanitize=undefined','-pthread','pin-tests.c','-o','pin-tests'])
assert 'cases=4' in run(['./pin-tests'])
for args in [['./pin'],['taskset','-c','1','./pin']]:
 out=run(args);assert re.search(r'allowed: 2 3\n',out) and re.search(r'running on CPU [23]',out),out
cg=pathlib.Path('/sys/fs/cgroup');leaf=cg/'codex-cortex-affinity-review';enabled='cpuset' in (cg/'cgroup.subtree_control').read_text().split();created=False
try:
 assert 'cpuset' in (cg/'cgroup.controllers').read_text().split()
 if not enabled:(cg/'cgroup.subtree_control').write_text('+cpuset')
 leaf.mkdir();created=True
 (leaf/'cpuset.mems').write_text((cg/'cpuset.mems.effective').read_text().strip())
 (leaf/'cpuset.cpus').write_text('0-1')
 out=run(['sh','-c','echo $$ > /sys/fs/cgroup/codex-cortex-affinity-review/cgroup.procs; exec ./pin'],1)
 assert 'pthread_setaffinity_np: 22' in records[-1]['output']
finally:
 if created:leaf.rmdir()
 if not enabled:(cg/'cgroup.subtree_control').write_text('-cpuset')
assert enabled==('cpuset' in (cg/'cgroup.subtree_control').read_text().split())
run(['file','arm32.elf']);run(['./arm32.elf'],42)
(root/'add3.c').write_text('long add3(long a,long b,long c){return a+b+c;}\n')
run(['gcc','-O2','-c','add3.c','-o','add3.o']);dis=run(['objdump','-d','add3.o']);assert re.search(r'0:\s+8b010000',dis) and re.search(r'4:\s+8b020000',dis) and 'ret' in dis
(root/'wide-va.c').write_text('#define _GNU_SOURCE\n#include <sys/mman.h>\n#include <stdint.h>\n#include <stdio.h>\n#include <unistd.h>\nint main(void){size_t n=sysconf(_SC_PAGESIZE);void*p=mmap((void*)(1ULL<<51),n,PROT_READ|PROT_WRITE,MAP_PRIVATE|MAP_ANONYMOUS,-1,0);if(p==MAP_FAILED){perror("mmap");return 1;}*(volatile unsigned char*)p=0x5a;printf("WIDE_VA address=%p wide52=%u value=%u\\n",p,(unsigned)((uintptr_t)p>=(1ULL<<51)),*(volatile unsigned char*)p);return munmap(p,n)!=0;}\n')
run(['gcc','-O2','-Wall','-Wextra','-Werror','wide-va.c','-o','wide-va']);wide=run(['./wide-va']);assert 'value=90' in wide
config=pathlib.Path('/boot/config-'+os.uname().release);chosen=[l for l in config.read_text().splitlines() if re.match(r'CONFIG_(ARM64_(VA_BITS|PA_BITS|[0-9]+K_PAGES|LPA2)|COMPAT)',l)]
capacities={str(p):p.read_text().strip() for p in pathlib.Path('/sys/devices/system/cpu').glob('cpu[0-9]*/cpu_capacity')}
result=dict(commands=len(records),kernel=os.uname().release,pageSize=os.sysconf('SC_PAGE_SIZE'),config=chosen,capacities=capacities,cpufreqAvailable=pathlib.Path('/sys/devices/system/cpu/cpu0/cpufreq').exists(),arm32StaticExit=42,cgroupRestored=True,guestCpuModel='TCG max; not historical HVF host',physicalBigLittle=False,easActivationMeasured=False,wideVaObservation=wide.strip(),userspace52BitAddressObserved=('wide52=1' in wide),actualKernelVaBitsProven=False)
(root/'result.json').write_text(json.dumps(result,indent=2)+'\n');print('CORTEX_A_GUEST_PASS',json.dumps(result),flush=True)
`);
const disk=join(lab,'guest.qcow2');assert.ok(!existsSync(disk),'Use a fresh work directory.');const base=process.env.MODERN_A_GUEST_BASE??'/private/tmp/gdb-lldb-ch10-12-20261202/linux-final/guest.qcow2';
const img=spawnSync('qemu-img',['create','-f','qcow2','-F','qcow2','-b',base,disk],{encoding:'utf8'});assert.equal(img.status,0,img.stderr);
const args=['-machine','virt','-accel','tcg,thread=multi','-cpu','max','-smp','4','-m','3g','-nographic','-monitor','none','-nic','none','-bios','/opt/homebrew/share/qemu/edk2-aarch64-code.fd','-drive','if=none,id=os,format=qcow2,file='+disk,'-device','virtio-blk-pci,drive=os','-virtfs','local,id=reviewout,path='+lab+',security_model=none,mount_tag=reviewout'];write('qemu-args.json',JSON.stringify(args,null,2)+'\n');
const child=spawn('qemu-system-aarch64',args,{stdio:['pipe','pipe','pipe']});let output='',login=false,sent=false,shutdown=false,expired=false;
const timer=setTimeout(()=>{expired=true;child.kill('SIGTERM');},900000);
function collect(b){output+=b.toString();write('serial.log',output);if(!login&&/login:/.test(output)){login=true;child.stdin.write('root\n');}if(login&&!sent&&/root@[^\r\n]*#/.test(output)){sent=true;child.stdin.write('mkdir -p /mnt/cortex-review; mount -t 9p -o trans=virtio,version=9p2000.L reviewout /mnt/cortex-review; python3 /mnt/cortex-review/run.py; echo CORTEX_RC=$?\n');}if(!shutdown&&/\r?\nCORTEX_RC=\d/.test(output)){shutdown=true;child.stdin.write('poweroff\n');}}
child.stdout.on('data',collect);child.stderr.on('data',collect);let code;try{code=await new Promise((ok,fail)=>{child.on('error',fail);child.on('close',ok);});}finally{clearTimeout(timer);}
assert.ok(!expired,'guest timeout');assert.equal(code,0,output.slice(-5000));assert.ok(output.includes('CORTEX_A_GUEST_PASS')&&/\r?\nCORTEX_RC=0/.test(output),output.slice(-7000));assert.ok(output.includes('reboot: Power down'));console.log('PASS Cortex-A actual Linux affinity/cpuset/AArch32; normal poweroff. '+lab);
