import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {spawn,spawnSync} from 'node:child_process';
import {readFileSync,writeFileSync,mkdirSync,copyFileSync,existsSync} from 'node:fs';
import {resolve,join,basename} from 'node:path';
const lab=resolve(process.env.GDB_FRONT_WORK??`/private/tmp/gdb-front-${Date.now()}`);
mkdirSync(lab,{recursive:true});const disk=join(lab,'guest.qcow2');assert.ok(!existsSync(disk),'Use a fresh work directory; base must be stopped.');
const dir='src/content/blog/tools/debugging/gdb-lldb';
const article=n=>readFileSync(join(dir,n),'utf8');
const blocks=s=>[...s.matchAll(/^```([^\n]*)\n([\s\S]*?)^```/gm)];
const named=(s,name)=>{const b=blocks(s).find(b=>b[1].includes(`title="${name}"`));assert.ok(b,name);return b[2];};
const tips=article('chapter11-practical-tips.md'),front=article('chapter10-tui-frontends.md');
const write=(n,s)=>writeFileSync(join(lab,n),s);
write('hello.c',named(article('chapter01-intro-and-install.md'),'hello.c'));
// Chapter 12 now works on a Cortex-M program (pump.c); the Linux DWARF checks below keep their own small inputs.
write('main.c',`int global_counter = 3;

static inline int square(int x) { return x * x; }

int compute(int a, int b) {
    int local = a + b;
    return square(local) + global_counter;
}

int main(void) {
    return compute(2, 3) & 0xff;
}
`);
write('sq.cpp',`inline int square(int x) { return x * x; }
inline int sum_of_squares(int a, int b) { return square(a) + square(b); }
int main(int argc, char**) { return sum_of_squares(argc, argc + 1); }
`);
// The chapter prints the whole program; the lab adds a stop where every local is live.
const bumpCall='    bump(5);\n';
const tipsSource=named(tips,'tips.cpp');assert.ok(tipsSource.includes(bumpCall)&&tipsSource.includes('int main() {\n'),'tips.cpp main');
write('tips.cpp',tipsSource.replace(bumpCall,'    checkpoint();\n'+bumpCall)
 .replace('int main() {\n','__attribute__((noinline)) void checkpoint() { asm volatile("nop" ::: "memory"); }\n\nint main() {\n'));
const init=blocks(tips).find(b=>b[1]==='gdb');assert.ok(init);write('recommended.gdbinit',init[2]+'\necho RECOMMENDED_INIT_PASS\\n\n');
assert.ok(tips.includes('(lldb) settings set target.skip-prologue false'));write('recommended.lldbinit','settings set target.skip-prologue false\n');
const cfg=blocks(front).find(b=>b[2].startsWith('set winminheight'));assert.ok(cfg);mkdirSync(join(lab,'cgdb-config'));write('cgdb-config/cgdbrc',cfg[2]);
write('parse-functions.py',`from elftools.elf.elffile import ELFFile

with open('main-O0', 'rb') as f:
    for cu in ELFFile(f).get_dwarf_info().iter_CUs():
        print(f"CU @ {cu.cu_offset:#x}, version {cu['version']}")
        for child in cu.get_top_DIE().iter_children():
            name = child.attributes.get('DW_AT_name')
            low_pc = child.attributes.get('DW_AT_low_pc')
            if child.tag == 'DW_TAG_subprogram' and name is not None and low_pc is not None:
                print(f"  {name.value.decode()} @ {low_pc.value:#x}")
`);
write('reverse.c',`int counter=0;__attribute__((noinline)) void bump(int step){for(int i=0;i<step;i++)counter+=i;}int main(void){bump(5);bump(3);return counter!=13;}\n`);
write('dap-client.py',String.raw`import os,sys,json,threading,queue,subprocess,pathlib,time,base64,re,resource
root=pathlib.Path.cwd();kind=sys.argv[1];argv=['gdb','-q','-nx','-i=dap']if kind=='gdb'else['lldb-dap-19']
env={**os.environ,'DEBUGINFOD_URLS':'','LC_ALL':'C.UTF-8','LLDB_DEBUGSERVER_PATH':'/usr/bin/lldb-server-19'}
env['LLDBDAP_LOG']=str(root/'lldb-dap-internal.log')
def core_limit():resource.setrlimit(resource.RLIMIT_CORE,(resource.RLIM_INFINITY,resource.RLIM_INFINITY))
err=open(root/('dap-'+kind+'-stderr.log'),'w');p=subprocess.Popen(argv,stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=err,env=env,preexec_fn=core_limit)
q=queue.Queue();messages=[];used=set();seq=0
log=root/('dap-'+kind+'.json')
def save():log.write_text(json.dumps(messages,ensure_ascii=False,indent=2))
def reader():
 try:
  while True:
   headers={}
   while True:
    line=p.stdout.readline()
    if not line:raise EOFError('adapter stdout EOF')
    if line==b'\r\n':break
    k,v=line.decode('ascii').split(':',1);headers[k.lower()]=v.strip()
   n=int(headers['content-length']);raw=b''
   while len(raw)<n:
    part=p.stdout.read(n-len(raw))
    if not part:raise EOFError('truncated payload')
    raw+=part
   q.put({'direction':'receive','bytes':n,'message':json.loads(raw)})
 except BaseException as e:q.put(e)
threading.Thread(target=reader,daemon=True).start()
def send(command,args):
 global seq
 seq+=1;m={'seq':seq,'type':'request','command':command,'arguments':args};raw=json.dumps(m,ensure_ascii=False).encode();messages.append({'direction':'send','bytes':len(raw),'message':m});save()
 p.stdin.write(('Content-Length: '+str(len(raw))+'\r\n\r\n').encode()+raw);p.stdin.flush();return seq
def wait(test,timeout=90):
 deadline=time.monotonic()+timeout
 while True:
  for i,m in enumerate(messages):
   if i not in used and m['direction']=='receive'and test(m['message']):used.add(i);return m['message']
  remaining=deadline-time.monotonic();assert remaining>0,('timeout',messages[-4:])
  m=q.get(timeout=remaining)
  if isinstance(m,BaseException):raise m
  messages.append(m);save()
def response(n):
 m=wait(lambda m:m.get('type')=='response'and m.get('request_seq')==n);assert m['success'],m;return m.get('body',{})
def request(command,args):return response(send(command,args))
def event(name):return wait(lambda m:m.get('type')=='event'and m.get('event')==name)
try:
 caps=request('initialize',{'clientID':'검증','adapterID':kind,'linesStartAt1':True,'columnsStartAt1':True,'pathFormat':'path','supportsVariableType':True})
 launch=send('launch',{'program':str(root/'hello'),'cwd':str(root),'stopOnEntry':False})
 event('initialized')
 line=next(i+1 for i,s in enumerate((root/'hello.c').read_text().splitlines())if 'if (n <= 1)'in s)
 bp=request('setBreakpoints',{'source':{'path':str(root/'hello.c')},'breakpoints':[{'line':line}]})
 if caps.get('supportsConfigurationDoneRequest'):request('configurationDone',{})
 response(launch);stop=event('stopped');tid=stop['body']['threadId']
 stack=request('stackTrace',{'threadId':tid});frame=stack['stackFrames'][0];assert 'factorial'in frame['name'],frame
 scopes=request('scopes',{'frameId':frame['id']});values=[]
 for scope in scopes['scopes']:
  if scope['name']in ['Locals','Arguments']:values+=request('variables',{'variablesReference':scope['variablesReference']})['variables']
 assert any(v['name']=='n'and v['value']=='5'for v in values),values
 memory={'supported':caps.get('supportsReadMemoryRequest',False)}
 if memory['supported']:
  ev=request('evaluate',{'expression':'&n','frameId':frame['id'],'context':'watch'})
  ref=ev.get('memoryReference')or re.search(r'0x[0-9a-fA-F]+',ev['result'])[0]
  data=request('readMemory',{'memoryReference':ref,'count':4});assert int.from_bytes(base64.b64decode(data['data']),'little')==5,data;memory['bytes']=4
 request('setBreakpoints',{'source':{'path':str(root/'hello.c')},'breakpoints':[]})
 request('continue',{'threadId':tid});exited=event('exited');assert exited['body']['exitCode']==0,exited;event('terminated');request('disconnect',{'terminateDebuggee':True});p.stdin.close()
 p.wait(timeout=15)
 if p.returncode!=0:
  for _ in range(100):
   dumped=subprocess.run(['coredumpctl','--output',str(root/'dap-self.core'),'dump','COREDUMP_PID='+str(p.pid),'_BOOT_ID='+pathlib.Path('/proc/sys/kernel/random/boot_id').read_text().strip().replace('-','')],text=True,capture_output=True)
   if dumped.returncode==0:break
   time.sleep(.1)
  if dumped.returncode==0:
   bt=subprocess.run(['gdb','-q','-nx','-batch','/usr/bin/lldb-dap-19',str(root/'dap-self.core'),'-ex','thread apply all bt'],text=True,capture_output=True,env=env);(root/'dap-self-stack.log').write_text(bt.stdout+bt.stderr)
 limitation=None
 if p.returncode!=0:
  stack=(root/'dap-self-stack.log').read_text()
  assert kind=='lldb'and p.returncode==-6 and 'free(): invalid pointer'in stack and '__run_exit_handlers'in stack,stack
  limitation='Debian LLDB19 exit-time invalid free after successful disconnect; not a clean adapter exit'
  print('EXPECTED_LLDB19_EXIT_ABORT')
 (root/('dap-'+kind+'-summary.json')).write_text(json.dumps({'adapter':argv,'factorialN':5,'scopes':[s['name']for s in scopes['scopes']],'registerScope':any(s['name']=='Registers'for s in scopes['scopes']),'memory':memory,'pendingBreakpoint':not bp['breakpoints'][0]['verified'],'status':p.returncode,'debuggeeExitCode':exited['body']['exitCode'],'normalAdapterExit':p.returncode==0,'knownRuntimeLimitation':limitation},indent=2))
 print('DAP_PASS',kind,'n=5',memory)
finally:
 if p.poll()is None:p.terminate();p.wait(timeout=10)
 while not q.empty():
  item=q.get_nowait()
  if not isinstance(item,BaseException):messages.append(item)
 save();err.close()
`);
write('cfi-rules.S',`.text
.global cfi_demo
.type cfi_demo,%function
cfi_demo:
.cfi_startproc
.cfi_undefined 19
nop
.cfi_same_value 19
ret
.cfi_endproc
.size cfi_demo, .-cfi_demo
`);
write('cfi-check.py',String.raw`from elftools.elf.elffile import ELFFile
from elftools.dwarf.callframe import FDE,RegisterRule
with open('cfi-rules.o','rb')as f:
 d=ELFFile(f).get_dwarf_info();rules=[row[19].type for e in d.EH_CFI_entries()if isinstance(e,FDE)for row in e.get_decoded().table if 19 in row]
 assert RegisterRule.UNDEFINED in rules and RegisterRule.SAME_VALUE in rules,rules
 print('CFI_UNDEFINED_SAME_VALUE_DISTINCT',rules)
`);
write('locations-check.py',String.raw`import json
from elftools.elf.elffile import ELFFile
from elftools.dwarf.locationlists import LocationParser,LocationEntry
with open('main-O2','rb')as f:
 d=ELFFile(f).get_dwarf_info();parser=LocationParser(d.location_lists());entries=[]
 for cu in d.iter_CUs():
  for die in cu.iter_DIEs():
   attr=die.attributes.get('DW_AT_location')
   if attr is None:continue
   location=parser.parse_from_attribute(attr,cu['version'],die=die)
   if isinstance(location,list):
    for loc in location:
     if isinstance(loc,LocationEntry):entries.append({'begin':loc.begin_offset,'end':loc.end_offset,'empty':loc.begin_offset==loc.end_offset,'expression':loc.loc_expr})
 assert entries and any(e['empty']for e in entries),entries
 open('location-ranges.json','w').write(json.dumps(entries,indent=2))
 print('EMPTY_LOCATION_RANGE_HAS_NO_PC',sum(e['empty']for e in entries))
`);
const packages=resolve(process.env.GDB_FRONT_PACKAGES??'/private/tmp/gdb-lldb-ch10-12-20261202/packages');
const manifest=JSON.parse(readFileSync(join(packages,'packages.json'),'utf8'));
for(const p of manifest){const file=join(packages,basename(p.Filename));assert.equal(createHash('sha256').update(readFileSync(file)).digest('hex'),p.SHA256);copyFileSync(file,join(lab,basename(file)));}write('packages.json',JSON.stringify(manifest,null,2));
write('run.py',String.raw`import os,pathlib,subprocess,json,time,shutil,re
from elftools.elf.elffile import ELFFile
root=pathlib.Path('/mnt/gdb-front');records=[];env={**os.environ,'DEBUGINFOD_URLS':'','LC_ALL':'C.UTF-8','LLDB_DEBUGSERVER_PATH':'/usr/bin/lldb-server-19'}
def run(args,matches=(),expected=0,cwd=root):
 r=subprocess.run(args,cwd=cwd,env=env,text=True,capture_output=True,timeout=180);out=r.stdout+r.stderr
 records.append({'command':args,'cwd':str(cwd),'status':r.returncode,'expectedStatus':expected,'output':out});(root/'commands.json').write_text(json.dumps(records,indent=2))
 assert r.returncode==expected,(args,r.returncode,out)
 for m in matches:assert m in out,(m,args,out)
 print('PASS',*args,flush=True);return out
def gdb(file,cmds,matches=(),expected=0,cwd=root):return run(['gdb','-q','-nx','-batch','-iex','set debuginfod enabled off','-ex','set confirm off',file]+[a for c in cmds for a in ['-ex',c]],matches,expected,cwd)
def lldb(file,cmds,matches=()):return run(['lldb-19','--no-lldbinit','--batch',file]+[a for c in cmds for a in ['-o',c]],matches)
package_manifest=json.loads((root/'packages.json').read_text())
query=['dpkg-query','-W','-f='+'$'+'{Package} '+'$'+'{Version}\n',*[p['Package']for p in package_manifest]]
probe=subprocess.run(query,text=True,capture_output=True);installed=dict(line.split(' ',1)for line in probe.stdout.splitlines())
if probe.returncode!=0 or any(installed.get(p['Package'])!=p['Version']for p in package_manifest):run(['dpkg','-i',*sorted(str(p)for p in root.glob('*.deb'))])
run(query,[p['Version']for p in package_manifest])
for args in [['uname','-a'],['gdb','--version'],['lldb-19','--version'],['cgdb','--version'],['tmux','-V'],['llvm-dwarfdump-19','--version']]:run(args)
run(['gcc','-g','-O0','hello.c','-o','hello'])
for adapter in ['gdb','lldb']:run(['python3','dap-client.py',adapter],['DAP_PASS',adapter,'n=5'])
# Independent tmux socket and config. Never use the user's terminal/session.
socket='/tmp/gdb-front-review-'+pathlib.Path('/proc/sys/kernel/random/boot_id').read_text().strip()[:8]+'.sock'
def tmux(*args):return run(['tmux','-S',socket,*args])
def capture(name,need):
 for _ in range(300):
  r=subprocess.run(['tmux','-S',socket,'capture-pane','-p','-S','-200','-t',name],env=env,text=True,capture_output=True)
  if r.returncode==0 and all(m in r.stdout for m in need):return r.stdout
  time.sleep(.1)
 raise AssertionError((name,need,r.stdout,r.stderr))
try:
 tmux('-f','/dev/null','new-session','-d','-s','tui','-x','120','-y','48','-c',str(root),'gdb -q -nx ./hello')
 capture('tui',['(gdb)']);tmux('send-keys','-t','tui','set pagination off','Enter','b factorial','Enter','run','Enter');capture('tui',['factorial (n=5)'])
 for layout,need in [('src',['hello.c','factorial']),('asm',['factorial+']),('regs',['Register group: general']),('split',['factorial+','hello.c'])]:
  tmux('send-keys','-t','tui','layout '+layout,'Enter');(root/('tui-'+layout+'.txt')).write_text(capture('tui',need))
 tmux('send-keys','-t','tui','info win','Enter');(root/'tui-info-win.txt').write_text(capture('tui',['src','asm','cmd','status','Focus']))
 tmux('send-keys','-t','tui','C-x','a');time.sleep(.2);tmux('send-keys','-t','tui','C-x','a');tmux('send-keys','-t','tui','p n','Enter');(root/'tui-keys.txt').write_text(capture('tui',['$1 = 5']))
 tmux('new-session','-d','-s','cgdb','-x','120','-y','48','-c',str(root),'env CGDB_DIR='+str(root/'cgdb-config')+' cgdb -q -nx ./hello')
 capture('cgdb',['(gdb)']);tmux('send-keys','-t','cgdb','Escape','i','b factorial','Enter','run','Enter');(root/'cgdb-stop.txt').write_text(capture('cgdb',['factorial (n=5)','hello.c']))
finally:
 tmux('kill-server');(root/'terminal-cleanup.json').write_text(json.dumps({'isolatedSocket':socket,'serverKilled':True}))
# Current excerpt plus explicit main; output settings, macros, prologue, record.
for flags,name in [(['-g','-O0'],'tips'),(['-g3','-Og'],'tips-g3'),(['-g','-O2'],'tips-O2')]:run(['g++',*flags,'tips.cpp','-o',name])
run(['./tips'],['13 3 2 hello 9999 7 0'])
gdb('tips',['b checkpoint','run','up','p v','p m','p s','p *v._M_impl._M_start@3','set print elements 10','p huge_vector','set print max-depth 1','p *graph','set print max-depth 0','p *graph'],['std::vector of length 3','std::map with 2 elements','"hello"','{1, 2, 3}','mid = {...}','= {...}'])
gdb('tips',['b checkpoint','run','up','set print max-depth unlimited','p *graph'],['id = 7','weight = 3'])
gdb('tips',['set print depth 1'],['Undefined set print command'],1)
gdb('tips',['b checkpoint','run','info macro BUF_SIZE'],['has no definition'])
gdb('tips-g3',['b checkpoint','run','info macro BUF_SIZE','p BUF_SIZE'],['#define BUF_SIZE 64','$1 = 64'])
gdb('tips',['source recommended.gdbinit','show print array-indexes','show confirm','b checkpoint','run','up','p v'],['RECOMMENDED_INIT_PASS','indexes is on','operations is off','[0] = 1'])
gdb('tips-O2',['b bump','run','info args','info line *$pc','disassemble /s bump'],['bump','tips.cpp'])
lldb('tips',['b bump','run','frame variable step'],['step = 5'])
lldb('tips',['command source recommended.lldbinit','b bump','run','thread list','register read x0','si','si','frame variable step'],['x0 = 0x0000000000000005','step = 5'])
run(['gcc','-g','-O0','reverse.c','-o','reverse'])
gdb('reverse',['b bump','run','record full','finish','p counter','watch counter','reverse-continue','p counter','reverse-continue','p counter','info record','record stop'],['$1 = 10','$2 = 6','$3 = 3','record-full'])
# DWARF structure, line/location/address domains, split/dwz and source remapping.
for flags,name in [(['-g','-O0'],'main-O0'),(['-g','-O2'],'main-O2'),(['-g','-gdwarf-4','-O0'],'main-v4')]:run(['gcc',*flags,'main.c','-o',name])
for opt in ['info','abbrev','rawline','decodedline','loc','frames-interp']:run(['readelf','--debug-dump='+opt,'main-O2'])
run(['gcc','-g','-c','cfi-rules.S','-o','cfi-rules.o']);run(['python3','cfi-check.py'],['CFI_UNDEFINED_SAME_VALUE_DISTINCT']);run(['python3','locations-check.py'],['EMPTY_LOCATION_RANGE_HAS_NO_PC'])
run(['llvm-dwarfdump-19','--verify','main-O0'],['No errors.']);run(['llvm-dwarfdump-19','--statistics','main-O2'])
run(['python3','parse-functions.py'],['version 5','compute @','square @'])
with open(root/'main-O0','rb')as f:
 elf=ELFFile(f);assert [cu['version']for cu in elf.get_dwarf_info().iter_CUs()]==[5]
 addr=elf.get_section_by_name('.symtab').get_symbol_by_name('compute')[0]['st_value']
run(['addr2line','-e','main-O0','-f','-i',hex(addr)],['compute','main.c:'])
with open(root/'main-v4','rb')as f:assert [cu['version']for cu in ELFFile(f).get_dwarf_info().iter_CUs()]==[4]
run(['g++','-g','-O0','-gsplit-dwarf','-c','tips.cpp','-o','tips-split.o']);run(['g++','tips-split.o','-o','tips-split'])
gdb('tips-split',['ptype Graph'],['struct Graph'])
(root/'tips-split.dwo').rename(root/'tips-split.dwo.away')
try:gdb('tips-split',['ptype Graph'],['Could not find DWO CU','No symbol'],1)
finally:(root/'tips-split.dwo.away').rename(root/'tips-split.dwo')
run(['llvm-dwp-19','tips-split.dwo','-o','tips-split.dwp'])
(root/'tips-split.dwo').rename(root/'tips-split.dwo.away')
try:gdb('tips-split',['ptype Graph'],['struct Graph'])
finally:(root/'tips-split.dwo.away').rename(root/'tips-split.dwo')
for name,level in [('dwz-a','-O0'),('dwz-b','-O1')]:run(['g++','-g','-gdwarf-4',level,'tips.cpp','-o',name])
before=sum((root/n).stat().st_size for n in ['dwz-a','dwz-b']);run(['dwz','-m','common.debug','dwz-a','dwz-b'])
after=sum((root/n).stat().st_size for n in ['dwz-a','dwz-b','common.debug']);assert after<before
(root/'dwz-metrics.json').write_text(json.dumps({'beforeTotal':before,'afterIncludingCommon':after}))
gdb('dwz-a',['ptype Graph'],['struct Graph']);gdb('dwz-b',['ptype Graph'],['struct Graph'])
for compiler,flag,name in [('g++','-g1','minimal'),('clang++-19','-gline-tables-only','lines-only')]:
 run([compiler,flag,'-O0','tips.cpp','-o',name]);gdb(name,['b bump','run','bt'],['bump','tips.cpp']);gdb(name,['ptype Graph'],['No symbol'],1)
# CU/skeleton/empty loc ranges and CFI u are parsed without assuming stable offsets.
with open(root/'main-O2','rb')as f:
 elf=ELFFile(f);d=elf.get_dwarf_info();assert elf.get_section_by_name('.eh_frame')
 ranges=[]
 for cu in d.iter_CUs():
  for die in cu.iter_DIEs():
   if 'DW_AT_low_pc'in die.attributes and 'DW_AT_high_pc'in die.attributes:
    lo=die.attributes['DW_AT_low_pc'].value;hi=die.attributes['DW_AT_high_pc'];end=hi.value if hi.form=='DW_FORM_addr'else lo+hi.value
    if lo==end:ranges.append({'tag':die.tag,'low':lo,'high':end,'empty':True})
 (root/'empty-die-ranges.json').write_text(json.dumps(ranges,indent=2))
source=root/'source-old';moved=root/'source-new';other=root/'source-client'
for p in [source,moved,other]:p.mkdir()
shutil.copy2(root/'main.c',source/'main.c');run(['gcc','-g','-O0','main.c','-o',str(root/'moved')],cwd=source)
(source/'main.c').rename(moved/'main.c');gdb('../moved',['list compute'],['No such file'],cwd=other)
gdb('../moved',['set substitute-path '+str(source)+' '+str(moved),'list compute'],['int compute'],cwd=other)
run(['gcc','-g','-O0','-fdebug-prefix-map='+str(moved)+'=.','main.c','-o',str(root/'mapped')],cwd=moved)
run(['llvm-dwarfdump-19','--debug-info','mapped'],['DW_AT_comp_dir\t(".")'])
run(['clang++-19','-g','-O2','sq.cpp','-o','inline-demo']);gdb('inline-demo',['b square','run','bt'],['square','sum_of_squares','main'])
print('GDB_FRONTENDS_DWARF_PASS',flush=True)
`);
const phase=process.argv.find(a=>a.startsWith('--phase='))?.slice(8)??'all';
assert.ok(['all','front','terminal','tips','dwarf','dap'].includes(phase));
if(phase!=='all') {
 let program=readFileSync(join(lab,'run.py'),'utf8');
 const frontAt=program.indexOf("for adapter in"),tipsAt=program.indexOf('# Current excerpt'),dwarfAt=program.indexOf('# DWARF structure'),end=program.indexOf("print('GDB_FRONTENDS_DWARF_PASS'");
 const pre=program.slice(0,frontAt),tail=program.slice(end);
 program=pre+(phase==='front'?program.slice(frontAt,tipsAt):phase==='terminal'?program.slice(program.indexOf('# Independent tmux'),tipsAt):phase==='tips'?program.slice(tipsAt,dwarfAt):phase==='dwarf'?program.slice(dwarfAt,end):"run(['python3','dap-client.py','lldb'],['DAP_PASS'])\n")+tail;
 write('run.py',program);
}
write('case-selection.json',JSON.stringify({phase},null,2));
const base=process.env.GDB_FRONT_BASE??'/private/tmp/gdb-lldb-ch07-09-20261202/linux-final/guest.qcow2';
const r=spawnSync('qemu-img',['create','-f','qcow2','-F','qcow2','-b',base,disk],{encoding:'utf8'});assert.equal(r.status,0,r.stderr);
const args=['-machine','virt','-accel','tcg,thread=multi','-cpu','max','-smp','4','-m','4g','-nographic','-monitor','none','-nic','none','-bios','/opt/homebrew/share/qemu/edk2-aarch64-code.fd','-drive','if=none,id=os,format=qcow2,file='+disk,'-device','virtio-blk-pci,drive=os','-virtfs','local,id=reviewout,path='+lab+',security_model=none,mount_tag=reviewout'];
write('qemu-args.json',JSON.stringify(args,null,2));
const child=spawn('qemu-system-aarch64',args,{stdio:['pipe','pipe','pipe']});let output='',login=false,sent=false,shutdown=false,expired=false;
const timer=setTimeout(()=>{expired=true;child.kill('SIGTERM');},900000);
function collect(b){output+=b.toString();write('serial.log',output);if(!login&&/login:/.test(output)){login=true;child.stdin.write('root\n');}if(login&&!sent&&/root@[^\r\n]*#/.test(output)){sent=true;child.stdin.write('mkdir -p /mnt/gdb-front; mount -t 9p -o trans=virtio,version=9p2000.L reviewout /mnt/gdb-front; python3 /mnt/gdb-front/run.py; echo FRONT_RC=$?\n');}if(!shutdown&&/\r?\nFRONT_RC=\d/.test(output)){shutdown=true;child.stdin.write('poweroff\n');}}
child.stdout.on('data',collect);child.stderr.on('data',collect);let code;try{code=await new Promise((ok,fail)=>{child.on('error',fail);child.on('close',ok);});}finally{clearTimeout(timer);}
assert.ok(!expired,'guest timeout');assert.equal(code,0,output.slice(-5000));assert.ok(output.includes('GDB_FRONTENDS_DWARF_PASS')&&/\r?\nFRONT_RC=0/.test(output),output.includes('Traceback')?output.slice(output.indexOf('Traceback'),output.indexOf('FRONT_RC=',output.indexOf('Traceback'))+12):output.slice(-7000));assert.ok(output.includes('reboot: Power down'));
console.log('PASS Linux frontends/tips/DWARF; normal poweroff. Evidence: '+lab);
