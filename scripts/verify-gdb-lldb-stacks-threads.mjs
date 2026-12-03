import assert from 'node:assert/strict';
import {spawn, spawnSync} from 'node:child_process';
import {existsSync, mkdirSync, readFileSync, writeFileSync} from 'node:fs';
import {join, resolve} from 'node:path';

// --host: native LLDB; otherwise boot a new Debian arm64 overlay with no NIC.
// --concurrency-only: isolate the thread/fork cases while diagnosing a fixture.
// GDB_STACK_WORK must be fresh for guest runs. GDB_STACK_BASE must be stopped.
const host = process.argv.includes('--host');
const lab = resolve(process.env.GDB_STACK_WORK ?? `/private/tmp/gdb-stacks-${Date.now()}`);
const disk = join(lab, 'guest.qcow2');
assert.ok(host || !existsSync(disk), 'Use a fresh GDB_STACK_WORK; existing disks are preserved.');
mkdirSync(lab, {recursive: true});
const root = resolve('src/content/blog/tools/debugging/gdb-lldb');
const sources = [4,5,6].map(n => readFileSync(join(root, ['chapter04-backtrace-frames.md','chapter05-breakpoints-watchpoints.md','chapter06-multithread-multiprocess.md'][n-4]),'utf8'));
function named(source, title) {
  const found = [...source.matchAll(/^```[^\n]* title="([^"]+)"\n([\s\S]*?)^```/gm)].find(m => m[1]===title);
  assert.ok(found, title);return found[2];
}
function write(name, body) {writeFileSync(join(lab,name),body);}
write('crash.c',named(sources[0],'crash.c'));
write('fact.c','#include <stdio.h>\n\n\n'+named(sources[0],'fact.c (4~9행)')+'int main(void) { printf("%d\\n", factorial(5)); }\n');
for(const [file,title] of [['inline.c','inline.c (5~13행)'],['tail.c','tail.c (5~16행)']]) {
  write(file,'#include <stdio.h>\n#include <stdlib.h>\n\n\n'+named(sources[0],title));
}
write('skipdemo.c','#include <stdio.h>\n#include <string.h>\n\n\n'+named(sources[0],'skipdemo.c (5~10행)')+'    return r != 10;\n}\n');
write('smash.c','#include <string.h>\n\nvoid fill(char* p,int n) { memset(p,\'A\',n); }\n\n\n'+named(sources[0],'smash.c (6~13행)')+'    return 0;\n}\n');
// Preserve each excerpt and distinguish the harness's missing declarations/main.
const bp=named(sources[1],'bp.cpp (발췌)');write('bp-excerpt.cpp',bp);
const inner=sources[1].match(/^```c(?:pp)?\n(void inner\(\) \{[\s\S]*?\n\})\n```/m)[1];
write('bp.cpp',`#include <vector>
#include <stdexcept>
#include <cstdio>
#include <cstring>
#include <csignal>
#include <dlfcn.h>
#include <fcntl.h>
#include <unistd.h>
struct Account { int value; int pad[3]; };
struct Record { int id; int value; };
${bp.slice(0,bp.indexOf('int main('))}
${inner}
__attribute__((noinline)) void after_inner() { asm volatile("" ::: "memory"); }
int main(int argc,char** argv) {
 const char* mode=argc>1?argv[1]:"loop";
 if(!strcmp(mode,"watch")) {process_withdrawal(50);volatile int observed=reader();(void)observed;bug_function();buggy_function();printf("balance=%d value=%d\\n",balance,my_struct.value);return 0;}
 if(!strcmp(mode,"inner")) {inner();after_inner();return 0;}
 if(!strcmp(mode,"throw")) {try{throw std::runtime_error("boom");}catch(const std::exception&){}try{std::vector<int> v;v.at(20000);}catch(const std::exception&){}return 0;}
 if(!strcmp(mode,"signal")) {signal(SIGPIPE,SIG_IGN);raise(SIGPIPE);puts("signal complete");return 0;}
 if(!strcmp(mode,"syscall")) {int fd=openat(AT_FDCWD,"/dev/null",O_RDONLY);if(fd<0)return 1;close(fd);return 0;}
 if(!strcmp(mode,"plugin")) {void* p=dlopen("./libplugin.so",RTLD_NOW);if(!p)return 1;auto f=(int(*)(int))dlsym(p,"my_plugin_function");if(!f)return 2;int r=f(7);dlclose(p);return r!=8;}
${bp.match(/    std::vector<Record> data[\s\S]*?(?=    process_withdrawal)/)[0]}
 printf("last=%d count=%zu\\n",data.back().value,data.size());
 return 0;
}
`);
write('plugin.c','int my_plugin_function(int x) { return x+1; }\n');
const worker=named(sources[0],'dead.c (10~18행)');write('dead-excerpt.c',worker);
write('dead.c',`#define _GNU_SOURCE
#include <pthread.h>
#include <unistd.h>
#include <stdio.h>
pthread_mutex_t m1=PTHREAD_MUTEX_INITIALIZER,m2=PTHREAD_MUTEX_INITIALIZER;
pthread_barrier_t start;
struct pair { pthread_mutex_t* first; pthread_mutex_t* second; };
${worker}
void* synced(void* arg) { pthread_barrier_wait(&start);return worker(arg); }
int main(void) {
 struct pair a={&m1,&m2},b={&m2,&m1};pthread_t t1,t2;
 pthread_barrier_init(&start,0,3);pthread_create(&t1,0,synced,&a);pthread_create(&t2,0,synced,&b);
 pthread_barrier_wait(&start);sleep(2);puts("ready");fflush(stdout);pause();return 0;
}
`);
write('mt.c',`#define _GNU_SOURCE
#include <pthread.h>
#include <stdio.h>
#include <unistd.h>
volatile unsigned long counter[2];
pthread_barrier_t gate;
__attribute__((noinline)) void checkpoint() { asm volatile("" ::: "memory"); }
void* worker(void* arg) {
 long id=(long)arg;
 pthread_setname_np(pthread_self(),id?"worker-1":"worker-0");
 pthread_barrier_wait(&gate);
 for(;;) {
  counter[id]++;
  asm volatile("nop" ::: "memory");
 }
}
int main(void) {
 pthread_t a,b;pthread_barrier_init(&gate,0,3);
 pthread_create(&a,0,worker,(void*)0);pthread_create(&b,0,worker,(void*)1);
 pthread_barrier_wait(&gate);checkpoint();
 pthread_join(a,0);pthread_join(b,0);return 0;
}
`);
write('fork.c',`#include <unistd.h>
#include <sys/wait.h>
#include <stdio.h>
#include <string.h>
__attribute__((noinline)) int child_work(int x) {
 return x*2;
}
__attribute__((noinline)) void parent_work(void) { asm volatile("" ::: "memory"); }
int main(int argc,char** argv) {
 pid_t pid=fork();if(pid<0)return 1;
 if(pid==0) {int r=child_work(21);printf("child %d\\n",r);fflush(stdout);if(argc>1 && !strcmp(argv[1],"exec"))execl("/bin/true","true",(char*)0);_exit(r!=42);}
 parent_work();int status;waitpid(pid,&status,0);return !WIFEXITED(status)||WEXITSTATUS(status);
}
`);
write('host-threads.cpp',`#include <thread>
#include <atomic>
std::atomic<int> ready{0};volatile unsigned long counter[2];
__attribute__((noinline)) void tick(int id) { counter[id]=counter[id]+1; }
void worker(int id) {ready.fetch_add(1);while(ready.load()!=2){}for(;;)tick(id);}
int main(){std::thread a(worker,0),b(worker,1);a.join();b.join();}
`);
const orderSource=readFileSync(resolve('src/content/blog/tools/debugging/sanitizers/chapter04-tsan.md'),'utf8');
write('lock-order.cpp',named(orderSource,'deadlock.cpp'));
const records=[];
function run(args,matches=[]) {
 const r=spawnSync(args[0],args.slice(1),{cwd:lab,encoding:'utf8',timeout:120000});
 const output=(r.stdout??'')+(r.stderr??'');records.push({command:args,status:r.status,output});
 write('host-commands.json',JSON.stringify(records,null,2));assert.equal(r.status,0,output);
 for(const m of matches)assert.ok(output.includes(m),m+'\n'+output);return output;
}
if(host) {
 run(['clang','--version']);run(['lldb','--version']);
 run(['clang','-g','-O0','crash.c','-o','crash']);
 run(['clang','-g','-O0','fact.c','-o','fact']);
 run(['clang++','-std=c++20','-g','-O0','bp.cpp','-o','bp']);
 run(['clang++','-std=c++20','-g','-O0','host-threads.cpp','-o','mt']);
 const lldb=(file,cmds,matches)=>run(['lldb','--no-lldbinit','--batch',file,...cmds.flatMap(c=>['-o',c])],matches);
 lldb('fact',['breakpoint set -n factorial -c "n == 2"','run','bt','frame select 3','frame variable n','up','down','frame info'],['n=2','n = 5','main']);
 lldb('bp',['settings set target.run-args watch','b process_withdrawal','run','watchpoint set variable balance','breakpoint disable','continue','watchpoint list','frame variable balance'],['old value: 100','new value: 50']);
 lldb('mt',['breakpoint set -n tick -c "id == 0"','run','breakpoint disable','expression -- unsigned long $peer = counter[1]','thread step-over --run-mode this-thread','expression -- counter[1] == $peer','thread list','thread backtrace all'],['= true','worker']);
 console.log('PASS native LLDB stack/watch/thread. Evidence: '+lab);process.exit(0);
}
write('run.py',String.raw`import pathlib,subprocess,os,json,time
root=pathlib.Path('/mnt/gdb-stacks');records=[]
def run(args,matches=(),expected=0,env_extra=None):
 env=os.environ.copy();env['DEBUGINFOD_URLS']=''
 if env_extra:env.update(env_extra)
 r=subprocess.run(args,cwd=root,env=env,text=True,capture_output=True,timeout=120)
 out=r.stdout+r.stderr;records.append({'command':args,'status':r.returncode,'expectedStatus':expected,'output':out})
 (root/'commands.json').write_text(json.dumps(records,indent=2))
 assert r.returncode==expected,(args,r.returncode,out)
 for m in matches:assert m in out,(m,args,out)
 print('PASS',*args,flush=True);return out
def gdb(file,cmds,matches=(),expected=0):
 return run(['gdb','-q','-nx','-batch','-iex','set debuginfod enabled off','-ex','set confirm off',file]+[a for c in cmds for a in ['-ex',c]],matches,expected)
def lldb(file,cmds,matches=()):
 return run(['lldb-19','--no-lldbinit','--batch',file]+[a for c in cmds for a in ['-o',c]],matches)
def script(name,text,file,matches=()):
 (root/name).write_text(text)
 return run(['gdb','-q','-nx','-batch','-iex','set debuginfod enabled off','-ex','set confirm off','-x',name,file],matches)
for args in [['uname','-a'],['gcc','--version'],['gdb','--version'],['lldb-19','--version']]:run(args)
for name in ['crash','fact','skipdemo']:run(['gcc','-g','-O0',name+'.c','-o',name])
out=gdb('crash',['run','bt full','frame 2','info args','info locals','info frame','up','down 2','bt 2','bt -2'],['SIGSEGV','deepest (n=0x0)','depth = 2','main ()','saved pc'])
gdb('crash',['run','generate-core-file crash.core'],['Saved corefile crash.core'])
gdb('crash',['core-file crash.core','bt','frame 0','p n'],['deepest (n=0x0)','$1 = (struct node *) 0x0'])
lldb('crash',['target create --core crash.core','bt','frame select 2','frame variable'],['deepest','deep','depth = 2'])
gdb('fact',['b factorial if n == 2','run','bt full','frame 3','p n'],['n=2','n=3','n=4','n=5','$1 = 5'])
gdb('skipdemo',['b work','run','skip function helper_len','step','python assert gdb.selected_frame().name() != "helper_len"','info skip'],['helper_len will be skipped'])
for name in ['inline','tail']:run(['gcc','-g','-O2',name+'.c','-o',name])
gdb('inline',['b square','run','bt','info frame'],['square','inlined into frame'])
gdb('tail',['b compute','run','bt','frame 1','info frame'],['helper','tail call frame'])
run(['gcc','-g','-O2','-fno-optimize-sibling-calls','tail.c','-o','tail-real'])
out=gdb('tail-real',['b compute','run','bt','frame 1','info frame'],['helper','saved pc']);assert 'tail call frame' not in out,out
run(['gcc','-g','-O0','-fsanitize=address','-fno-omit-frame-pointer','smash.c','-o','smash-asan'])
run(['./smash-asan'],['stack-buffer-overflow','fill','victim'],expected=1)
run(['gcc','-g','-O0','-fstack-protector-all','smash.c','-o','smash-protector'])
run(['./smash-protector'],['stack smashing detected'],expected=-6)
run(['g++','-std=c++20','-g','-O0','bp.cpp','-ldl','-o','bp'])
run(['gcc','-shared','-fPIC','-g','plugin.c','-o','libplugin.so'])
gdb('bp',['b process if r.id == 5234','run','python assert gdb.breakpoints()[0].hit_count == 0'],['exited normally'])
gdb('bp',['b process if r.id == 5236','run','p r.id','p r.value'],['$1 = 5236','$2 = 0'])
gdb('bp',['set breakpoint condition-evaluation host','show breakpoint condition-evaluation','b process','ignore 1 1428','run','p r.id','info breakpoints'],['$1 = 9996','hit 1429 times'])
script('log.gdb',r'''b process
commands 1
silent
printf "record-id=%d\n",r.id
continue
end
ignore 1 1425
run
''','bp',['record-id=9975','record-id=9982','record-id=9989','record-id=9996'])
gdb('bp',['tbreak main','run','info breakpoints'],['No breakpoints, watchpoints, tracepoints, or catchpoints.'])
gdb('bp',['b process','enable count 2 1','run','continue','info breakpoints','continue'],['breakpoint already hit 2 times','exited normally'])
gdb('bp',['b process_withdrawal','run watch','watch balance','delete 1','continue','continue'],['Hardware watchpoint','Old value = 100','New value = 50','New value = -1'])
gdb('bp',['b process_withdrawal','run watch','set can-use-hw-watchpoints 0','watch balance','delete 1','continue'],['Watchpoint 2: balance','Old value = 100','New value = 50'])
gdb('bp',['b reader','run watch','rwatch balance','delete 1','continue','bt'],['Hardware read watchpoint','reader'])
gdb('bp',['b reader','run watch','awatch balance','delete 1','continue'],['Hardware access (read/write) watchpoint'])
gdb('bp',['set can-use-hw-watchpoints 0','rwatch balance'],["Can't set read/access watchpoint when hardware watchpoints are disabled."],expected=1)
for location in [False,True]:
 code='''b inner
run inner
next
python
import gdb
gdb.execute("watch WATCH_LOCATIONlocal")
wp=gdb.breakpoints()[-1]
gdb.execute("b after_inner")
for _ in range(10):
    gdb.execute("continue")
    if gdb.selected_frame().name()=="after_inner":break
else:raise AssertionError("no after_inner stop")
assert wp.is_valid() == WATCH_EXPECTED
print("WATCH_SCOPE_PASS WATCH_EXPECTED")
end
'''.replace('WATCH_LOCATION','-location ' if location else '').replace('WATCH_EXPECTED',str(location))
 script('scope-'+str(location)+'.gdb',code,'bp',['WATCH_SCOPE_PASS '+str(location)])
gdb('bp',['catch throw std::out_of_range','run throw','bt'],['exception thrown','_M_range_check'])
gdb('bp',['catch signal SIGPIPE','run signal','bt'],['SIGPIPE'])
gdb('bp',['handle SIGPIPE nostop noprint pass','run signal'],['signal complete','exited normally'])
gdb('bp',['catch syscall openat','run syscall','continue'],['call to syscall openat','returned from syscall openat'])
gdb('bp',['set breakpoint pending on','b my_plugin_function','run plugin','bt','p x','continue'],['pending','my_plugin_function (x=7)','$1 = 7','exited normally'])
lldb('bp',['settings set target.run-args watch','b process_withdrawal','run','watchpoint set variable balance','breakpoint disable','continue','watchpoint list'],['old value: 100','new value: 50'])
for name in ['mt','dead']:run(['gcc','-g','-O0','-pthread',name+'.c','-o',name])
line=next(i+1 for i,s in enumerate((root/'mt.c').read_text().splitlines())if 'counter[id]++;' in s)
script('scheduler.gdb','b mt.c:'+str(line)+''' if id == 0
run
disable
set scheduler-locking on
python
import gdb
assert len(gdb.selected_inferior().threads())==3
before=[int(gdb.parse_and_eval("counter[0]")),int(gdb.parse_and_eval("counter[1]"))]
for _ in range(6):gdb.execute("next")
after=[int(gdb.parse_and_eval("counter[0]")),int(gdb.parse_and_eval("counter[1]"))]
assert after[0]>before[0] and after[1]==before[1],(before,after)
print("SCHEDULER_PASS",before,after)
end
set scheduler-locking off
thread apply all bt 2
''','mt',['SCHEDULER_PASS','worker-0','worker-1'])
script('nonstop.gdb','''set non-stop on
b checkpoint
run
info threads
python
import gdb,time
threads=gdb.selected_inferior().threads()
assert sum(t.is_running() for t in threads)==2
before=int(gdb.parse_and_eval("counter[1]"))
time.sleep(0.1)
after=int(gdb.parse_and_eval("counter[1]"))
assert after>before,(before,after)
print("NONSTOP_PASS",before,after)
end
interrupt -a
''','mt',['NONSTOP_PASS','(running)'])
p=subprocess.Popen(['./dead'],cwd=root,stdout=subprocess.PIPE,text=True)
try:
 assert p.stdout.readline().strip()=='ready'
 (root/'deadcheck.py').write_text('''import gdb
owners=[int(gdb.parse_and_eval("m1.__data.__owner")),int(gdb.parse_and_eval("m2.__data.__owner"))]
waits={}
for thread in gdb.selected_inferior().threads():
    thread.switch()
    frame=gdb.newest_frame()
    while frame:
        if frame.name()=="worker":
            frame.select()
            waits[thread.ptid[1]]=int(gdb.parse_and_eval("p->second->__data.__owner"))
            break
        frame=frame.older()
assert len(waits)==2 and set(waits)==set(owners), (waits,owners)
assert all(other!=tid and waits.get(other)==tid for tid,other in waits.items()),waits
print("DEADLOCK_CYCLE_PASS",waits)
''')
 run(['gdb','-q','-nx','-batch','-iex','set debuginfod enabled off','-p',str(p.pid),'-ex','thread apply all bt','-ex','source deadcheck.py','-ex','detach'],['worker','DEADLOCK_CYCLE_PASS'])
finally:p.kill();p.wait(timeout=10)
run(['gcc','-g','-O0','fork.c','-o','fork'])
run(['./fork'],['child 42'])
gdb('fork',['set follow-fork-mode child','b child_work','run','p x','info inferiors','continue'],['child_work (x=21)','$1 = 21','child 42'])
gdb('fork',['set detach-on-fork off','b parent_work','b child_work','run','info inferiors','inferior 2','continue','p x','kill inferiors 1 2'],['parent_work','child_work (x=21)','$1 = 21'])
gdb('fork',['set detach-on-fork off','b parent_work','run','python assert not gdb.parameter("schedule-multiple")','set schedule-multiple on','delete breakpoints','continue'],['parent_work','child 42','exited normally'])
gdb('fork',['set follow-fork-mode child','catch exec','run exec','info inferiors'],['executing new program','true'])
lldb('fork',['settings set target.process.follow-fork-mode child','breakpoint set --file fork.c --line 6','run','frame variable x','thread backtrace'],['child_work','x = 21'])
run(['g++','-g','-O0','-pthread','lock-order.cpp','-o','lock-order'])
run(['valgrind','--tool=helgrind','--error-exitcode=77','./lock-order'],['lock order','violated'],expected=77)
out=run(['valgrind','--tool=drd','--error-exitcode=77','./lock-order'],['ERROR SUMMARY: 0 errors'])
assert 'lock order' not in out,out
print('GDB_STACKS_PASS',flush=True)
`);
const concurrencyOnly=process.argv.includes('--concurrency-only');
if(concurrencyOnly) {
 const python=readFileSync(join(lab,'run.py'),'utf8');
 const definitions=python.slice(0,python.indexOf("for args in [['uname'"));
 const tests=python.slice(python.indexOf("for name in ['mt','dead']:"));
 write('run.py',definitions+tests);
}
write('case-selection.json',JSON.stringify({concurrencyOnly},null,2));
const base=process.env.GDB_STACK_BASE ?? '/private/tmp/gdb-lldb-review-20261201/foundations-linux-final/guest.qcow2';
const created=spawnSync('qemu-img',['create','-f','qcow2','-F','qcow2','-b',base,disk],{encoding:'utf8'});
assert.equal(created.status,0,created.stderr);
const args=['-machine','virt','-accel','tcg,thread=multi','-cpu','max','-smp','4','-m','4g','-nographic','-monitor','none','-nic','none','-bios','/opt/homebrew/share/qemu/edk2-aarch64-code.fd','-drive','if=none,id=os,format=qcow2,file='+disk,'-device','virtio-blk-pci,drive=os','-virtfs','local,id=reviewout,path='+lab+',security_model=none,mount_tag=reviewout'];
write('qemu-args.json',JSON.stringify(args,null,2));
const child=spawn('qemu-system-aarch64',args,{stdio:['pipe','pipe','pipe']});
let output='',login=false,sent=false,shutdown=false,expired=false;
const timer=setTimeout(()=>{expired=true;child.kill('SIGTERM');},900000);
function collect(b) {
 output+=b.toString();write('serial.log',output);
 if(!login&&/login:/.test(output)){login=true;child.stdin.write('root\n');}
 if(login&&!sent&&/root@[^\r\n]*#/.test(output)){sent=true;child.stdin.write('mkdir -p /mnt/gdb-stacks; mount -t 9p -o trans=virtio,version=9p2000.L reviewout /mnt/gdb-stacks; python3 /mnt/gdb-stacks/run.py; echo STACK_RC=$?\n');}
 if(!shutdown&&/\r?\nSTACK_RC=\d/.test(output)){shutdown=true;child.stdin.write('poweroff\n');}
}
child.stdout.on('data',collect);child.stderr.on('data',collect);
let code;try{code=await new Promise((ok,fail)=>{child.on('error',fail);child.on('close',ok);});}finally{clearTimeout(timer);}
const diagnostic=output.includes('Traceback')?output.slice(output.indexOf('Traceback'),output.indexOf('STACK_RC=',output.indexOf('Traceback'))+12):output.slice(-4000);
assert.ok(!expired,'guest timeout');assert.equal(code,0,diagnostic);
assert.ok(output.includes('GDB_STACKS_PASS')&&/\r?\nSTACK_RC=0/.test(output),diagnostic);
assert.ok(output.includes('reboot: Power down'),diagnostic);
console.log('PASS Linux '+(concurrencyOnly?'concurrency cases':'stack/watchpoint/thread/fork')+'; normal poweroff. Evidence: '+lab);
