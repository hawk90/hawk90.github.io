import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {spawn, spawnSync} from 'node:child_process';
import {basename, join, resolve} from 'node:path';
import {copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync} from 'node:fs';

// --host: native LLDB core/Python. Default: own core/RSP/Python cases in a fresh
// Debian arm64 overlay. GDB_REMOTE_BASE must be stopped; GDB_REMOTE_WORK is new.
// --phase=core|remote|python isolates a phase while diagnosing an example.
const host=process.argv.includes('--host');
const lab=resolve(process.env.GDB_REMOTE_WORK??`/private/tmp/gdb-remote-${Date.now()}`);
const disk=join(lab,'guest.qcow2');assert.ok(host||!existsSync(disk),'Use a fresh GDB_REMOTE_WORK.');
mkdirSync(lab,{recursive:true});
const root=resolve('src/content/blog/tools/debugging/gdb-lldb');
const article=n=>readFileSync(join(root,n),'utf8');
const intro=article('chapter01-intro-and-install.md'),core=article('chapter07-core-dump.md'),remote=article('chapter08-remote-debugging.md'),python=article('chapter09-python-scripting.md');
const blocks=s=>[...s.matchAll(/^```([^\n]*)\n([\s\S]*?)^```/gm)];
function named(s,title) {const m=blocks(s).find(b=>b[1].includes(`title="${title}"`));assert.ok(m,title);return m[2];}
function snippet(needle) {const m=blocks(python).find(b=>b[1].startsWith('python')&&b[2].includes(needle));assert.ok(m,needle);return m[2];}
function write(name,body) {writeFileSync(join(lab,name),body);}
write('hello.c',named(intro,'hello.c'));
write('rsp-check.mjs',named(remote,'rsp-check.mjs'));
write('my_cmds.py',named(python,'my_cmds.py'));
write('drive_lldb.py',snippet('debugger = lldb.SBDebugger.Create()'));
write('printers.py','import gdb\nimport gdb.printing\n'+['class PointPrinter:','class MyListPrinter:','class MyMapPrinter:'].map(snippet).join('\n'));
write('commands.py','import gdb\n'+['class HelloCmd(','class MyTop(','class StrLen(','class VizTree(','class UpperDecorator('].map(snippet).join('\n'));
write('alloc-return.py','import gdb\n'+snippet('class MallocReturn('));
write('alloc-size.py','import gdb\n'+snippet('class LogAllocs('));
write('events.py','import gdb\n'+snippet('def on_new_obj(event):'));
write('py.c',`#include <stdio.h>
#include <stdlib.h>
#include <string.h>
${named(python,'py.c (구조체 정의)')}
__attribute__((noinline)) void checkpoint(void) { asm volatile("nop" ::: "memory"); }
__attribute__((noinline)) int helper(int v) { return v*2; }
__attribute__((noinline)) int process(const char* msg) { return helper((int)strlen(msg)); }
int main(void) {
 struct Point p={3,4}; int values[]={10,20,30};struct MyList list={3,values};
 struct MapNode c={"baz",3,0},b={"bar",2,&c},a={"foo",1,&b};struct MyMap m={3,&a};
 struct Tree left={1,0,0},right={3,0,0},tree={2,&left,&right};struct Tree* root=&tree;
 const char* msg="hello, world";const char* utf8="한글";
 checkpoint();
 int result=process(msg);void* small=malloc(64);void* big=malloc(2097152);
 printf("small=%p big=%p result=%d\\n",small,big,result);
 free(small);free(big);return result!=24 || p.x+list.size+m.size+root->value!=11 || strlen(utf8)!=6;
}
`);
// The chapter prints the whole program; the lab adds one mode that turns core dumps off.
const maperrLine='    if (!std::strcmp(mode, "maperr"))\n';
const serverSource=named(core,'server.cpp');assert.ok(serverSource.includes(maperrLine),'server.cpp maperr branch');
write('server.cpp',serverSource.replace(maperrLine,'    if (!std::strcmp(mode, "nodump")) { prctl(PR_SET_DUMPABLE, 0); bad_pointer(); }\n'+maperrLine)
 .replace('#include <vector>\n','#include <vector>\n#include <sys/prctl.h>\n'));
write('uaf.c','#include <stdlib.h>\nint main(void){int* p=malloc(sizeof(int));*p=7;free(p);return *p;}\n');
write('maplab.c',`#include <sys/mman.h>
#include <fcntl.h>
#include <unistd.h>
#include <stdlib.h>
#include <stdio.h>
#include <string.h>
#include <signal.h>
int main(void){size_t n=8*1024*1024;int fd=open("map.data",O_CREAT|O_RDWR|O_TRUNC,0600);if(fd<0||ftruncate(fd,n))return 1;
 void* p=mmap(0,n,PROT_READ|PROT_WRITE,MAP_SHARED,fd,0);if(p==MAP_FAILED)return 2;
 void* heap=malloc(1024*1024);if(!heap)return 3;memset(p,'A',n);memset(heap,'B',1024*1024);
 printf("MAPPED=%p\\n",p);fflush(stdout);raise(SIGSEGV);return 0;}
`);
write('auto.c','int auto_value(void){return 7;}\n');
write('use-auto.c','#include <dlfcn.h>\nint main(void){void* h=dlopen("./libfixture.so",RTLD_NOW);if(!h)return 1;dlclose(h);return 0;}\n');
write('libfixture.so-gdb.py','print("OWN_LIBRARY_AUTOLOAD_PASS")\n');
const factorial=named(intro,'hello.c').match(/int factorial\(int n\) \{[\s\S]*?\n\}/)[0];
write('arm.c',factorial+'\nint main(void){return factorial(5)!=120;}\n');
for(const thumb of [false,true])write(thumb?'thumb-start.s':'arm-start.s',`.syntax unified
${thumb?'.thumb\n.thumb_func':'.arm'}
.global _start
_start:
bl main
mov${thumb?'s':''} r7, #1
svc #0
b .
`);
const records=[];
function run(args,matches=[],extraEnv={}) {
 const r=spawnSync(args[0],args.slice(1),{cwd:lab,env:{...process.env,...extraEnv},encoding:'utf8',timeout:120000});
 const output=(r.stdout??'')+(r.stderr??'');records.push({command:args,status:r.status,output});write('host-commands.json',JSON.stringify(records,null,2));
 assert.equal(r.status,0,output);for(const m of matches)assert.ok(output.includes(m),m+'\n'+output);return output;
}
run(['node','rsp-check.mjs'],['ASCII RSP framing checks passed']);
if(host) {
 run(['clang','--version']);run(['lldb','--version']);
 run(['clang','-g','-O0','hello.c','-o','hello']);run(['clang','-g','-O0','py.c','-o','py']);
 const lldb=(file,cmds,matches)=>run(['lldb','--no-lldbinit','--batch',file,...cmds.flatMap(c=>['-o',c])],matches);
 lldb('hello',['b factorial','run','frame variable n','process save-core --style stack hello.core'],['n = 5']);
 run(['file','hello.core'],['Mach-O']);
 run(['lldb','--no-lldbinit','--batch','--core','hello.core','hello','-o','bt','-o','frame variable n'],['factorial','n = 5']);
 lldb('py',['b checkpoint','run','up','command script import '+join(lab,'my_cmds.py'),'hello LLDB','frame variable p list','script v=lldb.frame.FindVariable("list"); assert v.GetNumChildren()==3; assert [v.GetChildAtIndex(i).GetValueAsSigned() for i in range(3)]==[10,20,30]; print("LLDB_PROVIDER_PASS")','script import my_cmds; provider=my_cmds.MyListProvider(v.GetNonSyntheticValue(),{}); assert provider.get_child_at_index(-1) is None and provider.get_child_at_index(3) is None; print("LLDB_PROVIDER_BOUNDS_PASS")'],['hello, LLDB','Point(3, 4)','LLDB_PROVIDER_PASS','LLDB_PROVIDER_BOUNDS_PASS']);
 const path=run(['lldb','-P']).trim();run(['xcrun','python3','drive_lldb.py'],['True 1'],{PYTHONPATH:path});
 console.log('PASS native LLDB Mach-O core and Python. Evidence: '+lab);process.exit(0);
}
run(['arm-none-eabi-gcc','--version']);
for(const thumb of [false,true])run(['arm-none-eabi-gcc','-g','-O0','-march=armv7-a',thumb?'-mthumb':'-marm','-nostdlib','-static','-Wl,-e,_start,-Ttext=0x20000',thumb?'thumb-start.s':'arm-start.s','arm.c','-o',thumb?'hello-thumb':'hello-arm']);
const packages=resolve(process.env.GDB_REMOTE_PACKAGES??'/private/tmp/gdb-lldb-ch07-09-20261202/packages');
const metadata=JSON.parse(readFileSync(join(packages,'packages.json'),'utf8'));
for(const p of metadata) {const file=join(packages,basename(p.Filename));assert.equal(createHash('sha256').update(readFileSync(file)).digest('hex'),p.SHA256);copyFileSync(file,join(lab,basename(file)));}
write('packages.json',JSON.stringify(metadata,null,2));
write('printer-check.py',String.raw`import gdb,pathlib,struct
gdb.execute('source printers.py')
gdb.execute('source commands.py')
HelloCmd()
gdb.execute('b checkpoint');gdb.execute('run');gdb.execute('up')
assert int(gdb.parse_and_eval('list')['data'][2])==30
assert bytes(gdb.selected_inferior().read_memory(gdb.parse_and_eval('list')['data'],12))==struct.pack('<iii',10,20,30)
for command,expected in [('p p','Point(3, 4)'),('p list','10, 20, 30'),('p m','foo'),('hello GDB','hello, GDB'),('my list','listing...')]:
    out=gdb.execute(command,to_string=True);assert expected in out,(command,out);print(out)
StrLen()
assert int(gdb.parse_and_eval('$strlen2(msg)'))==12
gdb.execute('set target-charset UTF-8')
assert int(gdb.parse_and_eval('$strlen2(utf8)'))==2
VizTree();gdb.execute('viz_tree root')
dot=pathlib.Path('tree.dot').read_text();assert dot.count('[label=')==3 and dot.count(' -> ')==2,dot
print('GDB_PRINTERS_COMMANDS_DOT_PASS')
`);
write('filter-check.py',String.raw`import gdb
gdb.execute('source commands.py');gdb.execute('b helper');gdb.execute('run')
raw=gdb.execute('bt',to_string=True);assert 'helper (' in raw,raw
HideHelper();filtered=gdb.execute('bt',to_string=True)
assert 'helper (' not in filtered and 'PROCESS (' in filtered,filtered
assert 'helper (' in gdb.execute('bt -no-filters',to_string=True)
print('GDB_FRAME_FILTER_PASS')
`);
write('alloc-check.py',String.raw`import gdb
gdb.execute('b checkpoint');gdb.execute('run');gdb.execute('source alloc-return.py');gdb.execute('delete breakpoints')
TraceMalloc('malloc',internal=True)
for _ in range(12):
    if not gdb.selected_inferior().pid:break
    gdb.execute('continue')
assert not gdb.selected_inferior().pid
print('GDB_MALLOC_RETURN_PASS')
`);
write('alloc-size-check.py',String.raw`import gdb
gdb.execute('b checkpoint');gdb.execute('run');gdb.execute('source alloc-size.py');gdb.execute('delete breakpoints')
bp=LogAllocs();gdb.execute('continue')
assert int(gdb.parse_and_eval('$x0'))==2097152
print('GDB_MALLOC_SIZE_PASS')
bp.delete();gdb.execute('continue')
`);
write('config-check.py',String.raw`import gdb
frame=gdb.newest_frame()
while frame and 'load_config' not in (frame.name() or ''):frame=frame.older()
assert frame;frame.select();assert int(gdb.parse_and_eval('config.entries'))==-1
print('CORE_CONFIG_ENTRIES_PASS -1')
`);
write('run.py',String.raw`import os,pathlib,subprocess,json,time,resource,shutil,re,hashlib,contextlib
from elftools.elf.elffile import ELFFile
root=pathlib.Path('/mnt/gdb-remote');records=[];servers=[]
def save(): (root/'commands.json').write_text(json.dumps(records,indent=2))
def run(args,matches=(),expected=0,cwd=root,extraenv=None,input=None):
 env=os.environ.copy();env.update(DEBUGINFOD_URLS='',LC_ALL='C.UTF-8')
 if extraenv:env.update(extraenv)
 try:r=subprocess.run(args,cwd=cwd,env=env,input=None if input is None else input.encode(),capture_output=True,timeout=120)
 except subprocess.TimeoutExpired as e:
  text=lambda x:x.decode(errors='replace')if isinstance(x,bytes)else x or ''
  records.append({'command':args,'status':None,'timeout':120,'output':text(e.stdout)+text(e.stderr)});save();raise
 out=r.stdout.decode('utf-8',errors='backslashreplace')+r.stderr.decode('utf-8',errors='backslashreplace')
 if 'debug remote' in ' '.join(args):
  (root/('command-'+str(len(records)+1)+'-stderr.bin')).write_bytes(r.stderr)
 records.append({'command':args,'cwd':str(cwd),'status':r.returncode,'expectedStatus':expected,'output':out});save()
 assert r.returncode==expected,(args,r.returncode,out)
 for m in matches:assert m in out,(m,args,out)
 print('PASS',*args,flush=True);return out
def gdb(file,commands,matches=(),expected=0):
 return run(['gdb','-q','-nx','-batch','-iex','set debuginfod enabled off','-ex','set confirm off',file]+[a for c in commands for a in ['-ex',c]],matches,expected)
def lldb(file,commands,matches=()):return run(['lldb-19','--no-lldbinit','--batch',file]+[a for c in commands for a in ['-o',c]],matches)
def digest(p):return hashlib.sha256(pathlib.Path(p).read_bytes()).hexdigest()
@contextlib.contextmanager
def server(args,label,port,extraenv=None):
 env=os.environ.copy();env.update(extraenv or {})
 log=open(root/(label+'.log'),'w');p=subprocess.Popen(args,cwd=root,env=env,stdout=log,stderr=subprocess.STDOUT,text=True)
 entry={'label':label,'command':args,'pid':p.pid,'cleanupRequired':False}
 try:
  for _ in range(200):
   assert p.poll() is None,(args,(root/(label+'.log')).read_text())
   listening=any(line.split()[1].split(':')[-1]==format(port,'04X') and line.split()[3]=='0A' for file in ['/proc/net/tcp','/proc/net/tcp6']for line in pathlib.Path(file).read_text().splitlines()[1:])
   if listening:break
   time.sleep(.05)
  else:raise AssertionError('listener timeout '+label)
  yield p
 finally:
  if p.poll() is None:
   entry['cleanupRequired']=True;p.terminate()
  try:p.wait(timeout=10)
  except subprocess.TimeoutExpired:p.kill();p.wait(timeout=10)
  entry['status']=p.returncode;servers.append(entry);(root/'servers.json').write_text(json.dumps(servers,indent=2));log.close()
core_pattern=pathlib.Path('/proc/sys/kernel/core_pattern');original_pattern=core_pattern.read_text()
pipe_limit=pathlib.Path('/proc/sys/kernel/core_pipe_limit');original_pipe_limit=pipe_limit.read_text()
try:
 run(['dpkg','-i',*sorted(str(p)for p in root.glob('*.deb')if not p.name.startswith('liblldb-19-dev_'))])
 for args in [['uname','-a'],['gdb','--version'],['lldb-19','--version'],['qemu-arm','--version'],['gdb-multiarch','--version']]:run(args)
 for name in ['hello','py']:run(['gcc','-g','-O0',name+'.c','-o',name])
 run(['./py'],['result=24'])
 # CORE: all policy changes below affect only this disposable guest.
 run(['g++','-g','-O0','server.cpp','-o','server'])
 boot_id=pathlib.Path('/proc/sys/kernel/random/boot_id').read_text().strip().replace('-','')
 area=pathlib.Path('/root/core-review-'+boot_id[:8]);area.mkdir(mode=0o700,exist_ok=True)
 core_pattern.write_text(str(area/'core.%e.%p'))
 def crash(program,args=(),limit=resource.RLIM_INFINITY,mask=None,expected=-11,extraenv=None):
  def setup():
   resource.setrlimit(resource.RLIMIT_CORE,(limit,resource.RLIM_INFINITY))
   if mask is not None:pathlib.Path('/proc/self/coredump_filter').write_text(hex(mask))
  env=os.environ.copy();env['LC_ALL']='C.UTF-8'
  if extraenv:env.update(extraenv)
  command=[str(root/program),*args];p=subprocess.Popen(command,cwd=area,env=env,stdout=subprocess.PIPE,stderr=subprocess.PIPE,text=True,preexec_fn=setup)
  stdout,stderr=p.communicate(timeout=120);out=stdout+stderr
  records.append({'command':command,'cwd':str(area),'status':p.returncode,'expectedStatus':expected,'pid':p.pid,'coreLimit':limit,'filter':mask,'output':out});save()
  assert p.returncode==expected,(command,p.returncode,out)
  path=area/('core.'+program[:15]+'.'+str(p.pid));print('PASS crash',program,args,flush=True);return path,out,p.pid
 path,_,_=crash('server',['maperr'],limit=0);assert not path.exists()
 path,_,_=crash('server',['nodump']);assert not path.exists()
 mapcore,_,_=crash('server',['maperr']);assert mapcore.exists()
 acccore,_,_=crash('server',['accerr']);assert acccore.exists()
 lengthcore,_,_=crash('server',['length'],expected=-6);assert lengthcore.exists()
 run(['readelf','-h',str(mapcore)],['CORE'])
 run(['readelf','-n',str(mapcore)],['NT_PRSTATUS','NT_SIGINFO','NT_FILE'])
 gdb('server',['core-file '+str(mapcore),'p $_siginfo._sifields._sigfault.si_addr','p $_siginfo.si_code','bt'],['0xdeadbeef','$2 = 1','bad_pointer'])
 gdb('server',['core-file '+str(acccore),'p $_siginfo.si_code','x/s $_siginfo._sifields._sigfault.si_addr'],['$1 = 2','read-only'])
 gdb('server',['core-file '+str(lengthcore),'source config-check.py'],['CORE_CONFIG_ENTRIES_PASS'])
 lldb('server',['target create --core '+str(mapcore),'bt'],['bad_pointer'])
 run(['objcopy','--only-keep-debug','server','server.debug'])
 run(['cp','server','server-stripped']);run(['strip','server-stripped'])
 build_id=re.search('Build ID: ([0-9a-f]+)',run(['readelf','-n','server-stripped']))[1]
 symbols=root/'symbols';target=symbols/'.build-id'/build_id[:2]/(build_id[2:]+'.debug');target.parent.mkdir(parents=True,exist_ok=True);shutil.copy2(root/'server.debug',target)
 run(['gdb','-q','-nx','-batch','-iex','set debuginfod enabled off','-iex','set debug-file-directory '+str(symbols),'server-stripped',str(mapcore),'-ex','bt'],['bad_pointer () at server.cpp:'])
 shutil.copy2(root/'server',root/'server-mutated')
 with open(root/'server-mutated','rb')as f:offset=ELFFile(f).get_section_by_name('.text')['sh_offset']
 with open(root/'server-mutated','r+b')as f:f.seek(offset);value=f.read(1);f.seek(offset);f.write(bytes([value[0]^1]))
 assert digest(root/'server')!=digest(root/'server-mutated')
 assert build_id in run(['readelf','-n','server-mutated'])
 (root/'build-id-mutation.json').write_text(json.dumps({'sameBuildId':build_id,'originalSha256':digest(root/'server'),'modifiedSha256':digest(root/'server-mutated'),'modifiedCopyExecuted':False},indent=2))
 run(['gcc','-g','-O0','maplab.c','-o','maplab']);metrics=[]
 for mask in [0x33,0x3f]:
  path,out,_=crash('maplab',mask=mask);address=int(re.search('MAPPED=(0x[0-9a-f]+)',out)[1],16)
  with open(path,'rb')as f:
   elf=ELFFile(f);segment=next(s for s in elf.iter_segments()if s['p_type']=='PT_LOAD' and s['p_vaddr']<=address<s['p_vaddr']+s['p_memsz']);size=segment['p_filesz']
  metrics.append({'filter':mask,'coreSize':path.stat().st_size,'mappedFileSavedBytes':size})
 assert metrics[0]['mappedFileSavedBytes']==0 and metrics[1]['mappedFileSavedBytes']>=8*1024*1024,metrics
 (root/'core-filter-metrics.json').write_text(json.dumps(metrics,indent=2))
 run(['gcc','-g','-O0','-fsanitize=address','uaf.c','-o','uaf'])
 path,_,_=crash('uaf',expected=1);assert not path.exists()
 path,_,_=crash('uaf',expected=-6,extraenv={'ASAN_OPTIONS':'abort_on_error=1:disable_coredump=0'});assert path.exists()
 run(['systemctl','start','systemd-coredump.socket'])
 configs=list(pathlib.Path('/usr/lib/sysctl.d').glob('*coredump*.conf'));assert configs
 pipeline=next(line.split('=',1)[1].strip()for config in configs for line in config.read_text().splitlines()if re.match(r'^kernel\.core_pattern\s*=',line) and line.split('=',1)[1].strip().startswith('|'))
 assert pipeline.startswith('|')
 (root/'systemd-config-selection.json').write_text(json.dumps({str(c):c.read_text()for c in configs},indent=2))
 pipe_limit.write_text('16')
 core_pattern.write_text(pipeline);systemd_results=[]
 for limit in [0,resource.RLIM_INFINITY]:
  _,_,pid=crash('server',['maperr'],limit=limit)
  for _ in range(100):
   p=subprocess.run(['coredumpctl','--no-pager','--json=short','list','COREDUMP_PID='+str(pid),'_BOOT_ID='+boot_id],capture_output=True,text=True)
   if p.returncode==0 and p.stdout.strip().startswith('['):
    data=json.loads(p.stdout)
    if data and data[-1].get('corefile')in ['none','present']:break
   time.sleep(.1)
  else:raise AssertionError(('no completed systemd core',pid,p.stdout,p.stderr))
  out=run(['coredumpctl','--no-pager','--json=short','list','COREDUMP_PID='+str(pid),'_BOOT_ID='+boot_id])
  entry=json.loads(out)[-1];assert entry['corefile']==('none'if limit==0 else'present'),entry
  systemd_results.append({'coreLimit':limit,'record':entry})
  if limit!=0:
   run(['coredumpctl','--output',str(root/'systemd.core'),'dump','COREDUMP_PID='+str(pid),'_BOOT_ID='+boot_id])
   gdb('server',['core-file systemd.core','bt'],['bad_pointer'])
 (root/'systemd-core-results.json').write_text(json.dumps({'pattern':pipeline,'results':systemd_results},indent=2))
 core_pattern.write_text(original_pattern)
 # REMOTE: clients only connect to our listeners inside this NIC-less guest.
 with server(['gdbserver','--once','127.0.0.1:49070','./hello'],'gnu-remote',49070)as p:
  out=gdb('hello',['set sysroot /','set debug remote 1','target remote 127.0.0.1:49070','b factorial','continue','p n','set debug remote 0','remote get /lib/aarch64-linux-gnu/libc.so.6 libc.copy','disable breakpoints','continue'],['$1 = 5','qSupported','QStartNoAckMode','Z0,'])
  assert digest(root/'libc.copy')==digest('/lib/aarch64-linux-gnu/libc.so.6');p.wait(timeout=10);assert p.returncode==0
  assert '5! = 120' in out+(root/'gnu-remote.log').read_text()
 with server(['gdbserver','--once','127.0.0.1:49071','./hello'],'gnu-remote-run-negative',49071):
  gdb('hello',['target remote 127.0.0.1:49071','run'],['does not support "run"'],expected=1)
 with server(['gdbserver','--multi','127.0.0.1:49072'],'gnu-extended',49072)as p:
  gdb('hello',['set sysroot /','target extended-remote 127.0.0.1:49072','set remote exec-file '+str(root/'hello'),'b factorial','run','p n','python first_pid=gdb.selected_inferior().pid','kill','run','python assert gdb.selected_inferior().pid != first_pid','p n','disable breakpoints','continue','info connections','disconnect'],['$1 = 5','$2 = 5','extended-remote'])
  assert p.poll()is None
  assert '5! = 120' in (root/'gnu-extended.log').read_text()
 gdb('hello',['target remote | gdbserver --once - ./hello','b factorial','continue','p n','disable breakpoints','continue'],['$1 = 5','5! = 120'])
 with server(['lldb-server-19','gdbserver','127.0.0.1:49073','./hello'],'llvm-remote',49073):
  lldb('hello',['gdb-remote 127.0.0.1:49073','b factorial','continue','frame variable n','breakpoint disable','continue'],['n = 5'])
 with server(['gdbserver','--once','127.0.0.1:49074','./hello'],'mixed-remote',49074):
  lldb('hello',['gdb-remote 127.0.0.1:49074','b factorial','continue','frame variable n','breakpoint disable','continue'],['n = 5'])
 remote_dir=pathlib.Path('/root/lldb-platform-'+pathlib.Path('/proc/sys/kernel/random/boot_id').read_text().strip()[:8]);remote_dir.mkdir(mode=0o700)
 local_digest=digest(root/'hello');remote_exe=remote_dir/'hello'
 with server(['lldb-server-19','platform','--listen','127.0.0.1:49077','--server'],'llvm-platform',49077,{'LLDB_DEBUGSERVER_PATH':shutil.which('lldb-server-19')}):
  lldb('hello',['platform select remote-linux','platform connect connect://127.0.0.1:49077','platform settings -w '+str(remote_dir),'target create --remote-file '+str(remote_exe)+' '+str(root/'hello'),'b factorial','run','frame variable n','breakpoint disable','continue','platform disconnect'],['n = 5'])
 assert digest(root/'hello')==digest(remote_exe)==local_digest
 (root/'platform-transfer.json').write_text(json.dumps({'local':str(root/'hello'),'remote':str(remote_exe),'sha256':local_digest,'localPreserved':True,'remoteCopyMatches':True},indent=2))
 for name,port,kind in [('hello-arm',49075,4),('hello-thumb',49076,2)]:
  with server(['qemu-arm','-g',str(port),'./'+name],name,port):
   commands=['set architecture arm','set debug remote 1','target remote 127.0.0.1:'+str(port),'b factorial','continue','p n','info registers r0 sp pc cpsr','disable breakpoints','continue']
   out=run(['gdb-multiarch','-q','-nx','-batch',name]+[a for c in commands for a in ['-ex',c]],['$1 = 5','Z0,'])
   assert re.search(r'Z0,[0-9a-f]+,'+str(kind),out),out[-2000:]
 run(['openocd','-f','interface/stlink.cfg','-f','target/stm32f4x.cfg'],['Open On-Chip Debugger','open failed'],expected=1)
 # PYTHON: execute article snippets in dependency order, including registration.
 path=run(['lldb-19','-P']).strip()
 result=subprocess.run(['python3','drive_lldb.py'],cwd=root,env={**os.environ,'PYTHONPATH':path,'LLDB_DEBUGSERVER_PATH':shutil.which('lldb-server-19')},text=True,capture_output=True,timeout=120)
 observation={'pythonPath':path,'status':result.returncode,'output':result.stdout+result.stderr}
 (root/'external-lldb-observation.json').write_text(json.dumps(observation,indent=2))
 print('EXTERNAL_LLDB_OBSERVATION',result.returncode,flush=True)
 if result.returncode!=0:
  assert 'ImportError' in observation['output'] and '_lldb' in observation['output'],observation
  run(['dpkg','-i',str(next(root.glob('liblldb-19-dev_*.deb')))])
 run(['python3','drive_lldb.py'],['True 1','n = 5'],extraenv={'PYTHONPATH':path,'LLDB_DEBUGSERVER_PATH':shutil.which('lldb-server-19')})
 run(['gdb','-q','-nx','-batch','-iex','set debuginfod enabled off','-ex','set confirm off','-x','printer-check.py','py'],['GDB_PRINTERS_COMMANDS_DOT_PASS'])
 run(['gdb','-q','-nx','-batch','-iex','set debuginfod enabled off','-ex','set confirm off','-x','filter-check.py','py'],['GDB_FRAME_FILTER_PASS'])
 write_path=root/'negative-check.py';write_path.write_text('import gdb\nraise gdb.GdbError("EXPECTED_REGRESSION_FAILURE")\n')
 run(['gdb','-q','-nx','-batch','-x','negative-check.py'],['EXPECTED_REGRESSION_FAILURE'],expected=1)
 run(['gdb','-q','-nx','-batch','-iex','set debuginfod enabled off','-ex','set confirm off','-x','alloc-check.py','py'],['malloc(64) -> 0x','malloc(2097152) -> 0x','GDB_MALLOC_RETURN_PASS'])
 run(['gdb','-q','-nx','-batch','-iex','set debuginfod enabled off','-ex','set confirm off','-x','alloc-size-check.py','py'],['big malloc: 2097152','GDB_MALLOC_SIZE_PASS'])
 gdb('py',['source events.py','b helper','run','disable breakpoints','continue'],['loaded ','stopped at helper','exit code 0'])
 mi=run(['gdb','-q','-nx','--interpreter=mi3','-iex','set debuginfod enabled off','-ex','set confirm off','py','-ex','b checkpoint','-ex','run','-ex','up','-ex','source printers.py'],['displayhint="array"','value="10"'],input='1-enable-pretty-printing\n2-var-create point * p\n3-var-create values * list\n4-var-list-children --all-values values\n5-gdb-exit\n')
 run(['gcc','-g','-shared','-fPIC','auto.c','-o','libfixture.so']);run(['gcc','-g','use-auto.c','-ldl','-o','use-auto'])
 gdb('use-auto',['run'],['auto-loading has been declined'])
 run(['gdb','-q','-nx','-batch','-iex','add-auto-load-safe-path '+str(root),'use-auto','-ex','run','-ex','info auto-load python-scripts'],['OWN_LIBRARY_AUTOLOAD_PASS'])
 lldb('py',['b checkpoint','run','up','command script import '+str(root/'my_cmds.py'),'hello LLDB','frame variable p list','script v=lldb.frame.FindVariable("list"); assert v.GetNumChildren()==3; assert [v.GetChildAtIndex(i).GetValueAsSigned() for i in range(3)]==[10,20,30]; print("LLDB_PROVIDER_PASS")'],['hello, LLDB','Point(3, 4)','LLDB_PROVIDER_PASS'])

finally:
 core_pattern.write_text(original_pattern);pipe_limit.write_text(original_pipe_limit)
 (root/'policy-restoration.json').write_text(json.dumps({'originalCorePattern':original_pattern,'restoredCorePattern':core_pattern.read_text(),'originalPipeLimit':original_pipe_limit,'restoredPipeLimit':pipe_limit.read_text(),'hostPolicyChanged':False},indent=2))
print('GDB_CORE_REMOTE_PYTHON_PASS',flush=True)
`);
const phase=process.argv.find(a=>a.startsWith('--phase='))?.slice(8)??'all';
assert.ok(['all','core','remote','python'].includes(phase),'Invalid --phase');
if(phase!=='all') {
 let program=readFileSync(join(lab,'run.py'),'utf8');
 const markers=[' # CORE:',' # REMOTE:',' # PYTHON:'];
 for(const [i,name]of ['core','remote','python'].entries()) {
  if(name===phase)continue;
  const start=program.indexOf(markers[i]),end=i<2?program.indexOf(markers[i+1]):program.indexOf('\nfinally:');
  program=program.slice(0,start)+program.slice(end);
 }
 write('run.py',program);
}
write('case-selection.json',JSON.stringify({phase},null,2));
const base=process.env.GDB_REMOTE_BASE??'/private/tmp/gdb-lldb-ch04-06-20261202/linux-final/guest.qcow2';
const created=spawnSync('qemu-img',['create','-f','qcow2','-F','qcow2','-b',base,disk],{encoding:'utf8'});assert.equal(created.status,0,created.stderr);
const args=['-machine','virt','-accel','tcg,thread=multi','-cpu','max','-smp','4','-m','4g','-nographic','-monitor','none','-nic','none','-bios','/opt/homebrew/share/qemu/edk2-aarch64-code.fd','-drive','if=none,id=os,format=qcow2,file='+disk,'-device','virtio-blk-pci,drive=os','-virtfs','local,id=reviewout,path='+lab+',security_model=none,mount_tag=reviewout'];
write('qemu-args.json',JSON.stringify(args,null,2));
const child=spawn('qemu-system-aarch64',args,{stdio:['pipe','pipe','pipe']});let output='',login=false,sent=false,shutdown=false,expired=false;
const timer=setTimeout(()=>{expired=true;child.kill('SIGTERM');},900000);
function collect(b) {
 output+=b.toString();write('serial.log',output);
 if(!login&&/login:/.test(output)){login=true;child.stdin.write('root\n');}
 if(login&&!sent&&/root@[^\r\n]*#/.test(output)){sent=true;child.stdin.write('mkdir -p /mnt/gdb-remote; mount -t 9p -o trans=virtio,version=9p2000.L reviewout /mnt/gdb-remote; python3 /mnt/gdb-remote/run.py; echo REMOTE_RC=$?\n');}
 if(!shutdown&&/\r?\nREMOTE_RC=\d/.test(output)){shutdown=true;child.stdin.write('poweroff\n');}
}
child.stdout.on('data',collect);child.stderr.on('data',collect);
let code;try{code=await new Promise((ok,fail)=>{child.on('error',fail);child.on('close',ok);});}finally{clearTimeout(timer);}
const diagnostic=output.includes('Traceback')?output.slice(output.indexOf('Traceback'),output.indexOf('REMOTE_RC=',output.indexOf('Traceback'))+12):output.slice(-4000);
assert.ok(!expired,'guest timeout');assert.equal(code,0,diagnostic);
assert.ok(output.includes('GDB_CORE_REMOTE_PYTHON_PASS')&&/\r?\nREMOTE_RC=0/.test(output),diagnostic);assert.ok(output.includes('reboot: Power down'),diagnostic);
console.log('PASS Linux '+phase+' phase; normal poweroff. Evidence: '+lab);
