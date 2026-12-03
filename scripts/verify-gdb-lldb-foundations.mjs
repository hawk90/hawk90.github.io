import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {spawn, spawnSync} from 'node:child_process';
import {copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync} from 'node:fs';
import {basename, join, resolve} from 'node:path';

// Host: node scripts/verify-gdb-lldb-foundations.mjs --host
// Guest: GDB_REVIEW_PACKAGES=<directory containing packages.json and .deb files>
//        GDB_REVIEW_BASE=<stopped Debian arm64 qcow2> node scripts/verify-gdb-lldb-foundations.mjs
// Each guest run needs a fresh GDB_REVIEW_WORK directory. No host policy changes.
const host = process.argv.includes('--host');
const lab = resolve(process.env.GDB_REVIEW_WORK ?? `/private/tmp/gdb-foundations-${Date.now()}`);
mkdirSync(lab, {recursive: true});
const sourceRoot = resolve('src/content/blog/tools/debugging/gdb-lldb');
function article(name) { return readFileSync(join(sourceRoot, name), 'utf8'); }
function named(source, name) {
  const found = [...source.matchAll(/^```[^\n]* title="([^"]+)"\n([\s\S]*?)^```/gm)].find(m => m[1] === name);
  assert.ok(found, `missing ${name}`); return found[2];
}
const intro = article('chapter01-intro-and-install.md');
writeFileSync(join(lab, 'hello.c'), named(intro, 'hello.c'));
writeFileSync(join(lab, 'basics.cpp'), named(article('chapter02-basic-commands.md'), 'basics.cpp'));
const inspecting = article('chapter03-inspecting-state.md');
writeFileSync(join(lab, 'opt.c'), named(inspecting, 'opt.c'));
const vars = inspecting.match(/^```cpp\n([\s\S]*?)^```/m)[1];
// The article explicitly lists selected locals, rather than a complete inspect.cpp.
// Only missing declarations, setup, and cleanup below are supplied by this harness.
writeFileSync(join(lab, 'inspect.cpp'), `#include <cstdio>
#include <cstdlib>
#include <vector>
#include <span>
#include <memory>
struct Point { int x; int y; char name[20]; };
struct Node { int value; Node* next; };
Node* make_list(int n) { Node* p=nullptr; while(n) p=new Node{n--,p}; return p; }
void destroy_list(Node* p) { while(p){Node* q=p->next;delete p;p=q;} }
struct Base { virtual ~Base()=default; int id=7; };
struct Derived : Base { int extra=42; };
__attribute__((noinline)) void checkpoint() { asm volatile("" ::: "memory"); }
int main() {
${vars}
*heap=99;
std::span<int> view(v.data(),3);
auto owner=std::make_unique<int>(42);
checkpoint();
printf("%s %u %d %d %d %zu\\n",greeting,marker[1],pt.x,head->value,*heap,view.size());
free(heap); delete p; destroy_list(head); destroy_list(big);
}
`);
const records = [];
function run(args, matches = []) {
  const r = spawnSync(args[0], args.slice(1), {cwd: lab, encoding: 'utf8', timeout: 120000});
  const output = (r.stdout ?? '') + (r.stderr ?? '');
  records.push({command: args, status: r.status, output});
  writeFileSync(join(lab, 'host-commands.json'), JSON.stringify(records, null, 2));
  assert.equal(r.status, 0, output); for (const m of matches) assert.ok(output.includes(m), `${m}\n${output}`);
  return output;
}
if (host) {
  run(['clang', '--version']); run(['lldb', '--version']);
  run(['clang', '-g', '-O0', 'hello.c', '-o', 'hello']);
  run(['clang++', '-std=c++20', '-g', '-O0', 'basics.cpp', '-o', 'basics']);
  run(['clang++', '-std=c++20', '-g', '-O0', 'inspect.cpp', '-o', 'inspect']);
  function lldb(file, commands, matches) {
    return run(['lldb', '--no-lldbinit', '--batch', file, ...commands.flatMap(c => ['-o', c])], matches);
  }
  lldb('hello', ['breakpoint set -n factorial', 'run', 'frame variable n', 'bt', 'breakpoint disable', 'continue'], ['n = 5', '5! = 120']);
  lldb('basics', ['b basics.cpp:27', 'run', 'step', 'frame variable a b', 'finish', 'next', 'frame variable z', 'breakpoint disable', 'continue'], ['a = 1', 'b = 2', 'z = 3', 'total=7']);
  lldb('inspect', ['b checkpoint', 'run', 'up', 'memory read -f c-string -c 1 &greeting', 'memory find -s "ABC" -- &pattern[0] (&pattern[0]+8)', 'frame variable v view owner', 'expression -- (char*)(&pattern+8)-(char*)&pattern', 'expression -- (&pattern[0]+8)-&pattern[0]', 'expression -- pt.x + pt.y'], ['Hello, world', 'data found at location:', 'size=5', 'size=3', '42', '= 64', '= 8', '= 7']);
  console.log('PASS native LLDB foundations. Evidence: ' + lab);
  process.exit(0);
}
const packages = resolve(process.env.GDB_REVIEW_PACKAGES ?? '/private/tmp/gdb-lldb-review-20261201');
const metadata = JSON.parse(readFileSync(join(packages, 'packages.json'), 'utf8'));
for (const entry of metadata) {
  const name = basename(entry.Filename), from = join(packages, name);
  assert.equal(createHash('sha256').update(readFileSync(from)).digest('hex'), entry.SHA256, name);
  copyFileSync(from, join(lab, name));
}
writeFileSync(join(lab, 'packages.json'), JSON.stringify(metadata, null, 2));
writeFileSync(join(lab, 'run.py'), String.raw`import pathlib,subprocess,os,json
root=pathlib.Path('/mnt/gdb-review'); records=[]
def run(args, matches=(), expected=0):
 env=os.environ.copy();env['DEBUGINFOD_URLS']=''
 r=subprocess.run(args,cwd=root,env=env,text=True,capture_output=True,timeout=120)
 out=r.stdout+r.stderr
 records.append({'command':args,'status':r.returncode,'output':out})
 (root/'commands.json').write_text(json.dumps(records,indent=2))
 assert r.returncode==expected,(args,r.returncode,out)
 for m in matches: assert m in out,(m,args,out)
 print('PASS',*args,flush=True);return out
def gdb(file,cmds,matches=(),expected=0):
 return run(['gdb','-q','-nx','-batch','-iex','set debuginfod enabled off','-ex','set confirm off',file]+[a for c in cmds for a in ['-ex',c]],matches,expected)
def lldb(file,cmds,matches=()):
 return run(['lldb-19','--no-lldbinit','--batch',file]+[a for c in cmds for a in ['-o',c]],matches)
run(['dpkg','-i',*sorted(str(p)for p in root.glob('*.deb'))])
for args in [['uname','-a'],['gcc','--version'],['gdb','--version'],['lldb-19','--version']]:run(args)
run(['gcc','-g','-O0','hello.c','-o','hello'])
run(['./hello'],['5! = 120'])
gdb('hello',['b factorial','run','p n','bt','disable','continue'],['$1 = 5','main (','5! = 120'])
run(['gcc','-g','-O0','-fomit-frame-pointer','hello.c','-o','hello-no-fp'])
gdb('hello-no-fp',['b factorial if n == 2','run','bt'],['n=2','n=3','n=4','n=5','main ('])
run(['gcc','-O0','hello.c','-o','hello-nog'])
out=gdb('hello-nog',['b main','run','info source','bt'],['Breakpoint 1','main ()'])
assert 'hello.c:' not in out and 'No current source file' in out,out
run(['objcopy','--only-keep-debug','hello','hello.debug'])
run(['cp','hello','hello-separate']);run(['strip','--strip-debug','hello-separate'])
run(['objcopy','--add-gnu-debuglink=hello.debug','hello-separate'])
gdb('hello-separate',['b factorial','run','p n'],['$1 = 5','hello.c:'])
run(['g++','-std=c++20','-g','-O0','basics.cpp','-o','basics'])
run(['./basics'],['z=3 total=7 box=42'])
gdb('basics',['b basics.cpp:27','run','next','p z'],['$1 = 3'])
gdb('basics',['b basics.cpp:27','run','step','p a','p b','finish','next','p z'],['$1 = 1','$2 = 2','Value returned is $3 = 3','$4 = 3'])
gdb('basics',['b basics.cpp:27','b add','run','next','bt'],['Breakpoint 2, add','main ('])
out=gdb('basics',['b Parser::parse','run','continue 2','p buf'],['buf=','"ok"','"ERROR"'])
assert out.count('Breakpoint 1, Parser::parse')==2,out
gdb('basics',['b Parser::parse if $_streq(buf,"ERROR")','run','p buf'],['"ERROR"'])
gdb('basics',['b basics.cpp:35 if i == 2','run','p i','disable','until 37','p total','continue'],['$1 = 2','$2 = 7','total=7'])
# A separately compiled callee has symbols but no line table: default step skips it.
(root/'caller.c').write_text('int callee(int);\nint main(void) {\n int z=callee(7);\n return z;\n}\n')
(root/'callee.c').write_text('int callee(int x){return x+1;}\n')
run(['gcc','-O0','-c','callee.c','-o','callee.o'])
run(['gcc','-g','-O0','caller.c','callee.o','-o','caller'])
gdb('caller',['b caller.c:3','run','step','bt','p z'],['caller.c:4','$1 = 8'])
run(['g++','-std=c++20','-g','-O0','inspect.cpp','-o','inspect'])
commands=['b checkpoint','run','up','x/4wx greeting','x/s greeting','ptype /o pt','p v','p v._M_impl._M_finish-v._M_impl._M_start','p (char*)v._M_impl._M_finish-(char*)v._M_impl._M_start','p (char*)(&pattern+8)-(char*)&pattern','p (&pattern[0]+8)-&pattern[0]','find /b pattern, +8, \'A\', \'B\', \'C\'','dump binary memory greeting.bin greeting greeting+16',"set var greeting[0] = 'J'",'p greeting','restore greeting.bin binary greeting','p greeting','set print object on','p *p','p *heap','p add(1,2)']
# inspect.cpp has no add; function-call side effects are tested below on basics.
gdb('inspect',commands[:-1],['0x6c6c6548','Hello, world','length 5',' = 5',' = 20',' = 64',' = 8','1 pattern found.','Jello, world','extra = 42',' = 99'])
assert (root/'greeting.bin').read_bytes()==b'Hello, world\0\0\0\0'
(root/'list.gdb').write_text('b checkpoint\nrun\nup\nset $node = head\nset $count = 0\nwhile $node != 0 && $count < 10\nset $count = $count + 1\nset $node = $node->next\nend\np $count\n')
run(['gdb','-q','-nx','-batch','-x','list.gdb','inspect'],['$1 = 3'])
gdb('basics',['b basics.cpp:27','run','p add(1,2)'],['$1 = 3'])
run(['gcc','-g','-O2','-Wall','-Werror','opt.c','-o','opt'])
gdb('opt',['b opt.c:8','run','info locals','disassemble scale'],['result = 83','scale'])
lldb('hello',['b factorial','run','frame variable n','bt','breakpoint disable','continue'],['n = 5','5! = 120'])
lldb('basics',['b basics.cpp:27','run','step','frame variable a b','finish','next','frame variable z','breakpoint disable','continue'],['a = 1','b = 2','z = 3','total=7'])
lldb('inspect',['b checkpoint','run','up','memory read -f c-string -c 1 &greeting','memory find -s "ABC" -- &pattern[0] (&pattern[0]+8)','frame variable v','expression -- (char*)(&pattern+8)-(char*)&pattern','expression -- (&pattern[0]+8)-&pattern[0]'],['Hello, world','data found at location:','size=5','= 64','= 8'])
print('GDB_FOUNDATIONS_PASS',flush=True)
`);
const disk = join(lab, 'guest.qcow2');
assert.ok(!existsSync(disk), 'Use a new GDB_REVIEW_WORK; existing disks are preserved.');
const base = process.env.GDB_REVIEW_BASE ?? '/private/tmp/dwarf-gdb-review-20261201/linux-validated/guest.qcow2';
const created = spawnSync('qemu-img', ['create','-f','qcow2','-F','qcow2','-b',base,disk], {encoding:'utf8'});
assert.equal(created.status, 0, created.stderr);
const args = ['-machine','virt','-accel','tcg,thread=multi','-cpu','max','-smp','4','-m','4g','-nographic','-monitor','none','-nic','none','-bios','/opt/homebrew/share/qemu/edk2-aarch64-code.fd','-drive','if=none,id=os,format=qcow2,file='+disk,'-device','virtio-blk-pci,drive=os','-virtfs','local,id=reviewout,path='+lab+',security_model=none,mount_tag=reviewout'];
writeFileSync(join(lab,'args.json'), JSON.stringify(args,null,2));
const child=spawn('qemu-system-aarch64',args,{stdio:['pipe','pipe','pipe']});
let output='',login=false,sent=false,shutdown=false,expired=false;
const timer=setTimeout(()=>{expired=true;child.kill('SIGTERM');},900000);
function collect(b) {
  output+=b.toString(); writeFileSync(join(lab,'serial.log'),output);
  if(!login&&/login:/.test(output)){login=true;child.stdin.write('root\n');}
  if(login&&!sent&&/root@[^\r\n]*#/.test(output)){sent=true;child.stdin.write('mkdir -p /mnt/gdb-review; mount -t 9p -o trans=virtio,version=9p2000.L reviewout /mnt/gdb-review; python3 /mnt/gdb-review/run.py; echo GDB_RC=$?\n');}
  if(!shutdown&&/\r?\nGDB_RC=\d/.test(output)){shutdown=true;child.stdin.write('poweroff\n');}
}
child.stdout.on('data',collect);child.stderr.on('data',collect);
let code;try{code=await new Promise((ok,fail)=>{child.on('error',fail);child.on('close',ok);});}finally{clearTimeout(timer);}
assert.ok(!expired,'guest timeout');assert.equal(code,0,output.slice(-4000));
assert.ok(output.includes('GDB_FOUNDATIONS_PASS'),output.slice(-4000));
assert.ok(output.includes('reboot: Power down'),output.slice(-4000));
console.log('PASS Linux GDB/LLDB foundations; normal poweroff. Evidence: '+lab);
