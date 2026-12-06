import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync, readdirSync, existsSync, copyFileSync } from 'node:fs';
import { resolve, join } from 'node:path';

const lab = resolve(process.env.MEMORY_REVIEW_WORK ?? '/private/tmp/build-series-review-20261201/memory-guest');
mkdirSync(lab, { recursive: true });
const packageDir=resolve(process.env.MEMORY_REVIEW_PACKAGES??join(lab,'..'));
for(const name of readdirSync(packageDir).filter(n=>n.endsWith('.deb')))copyFileSync(join(packageDir,name),join(lab,name));
for (const series of ['sanitizers', 'valgrind']) {
  const dir = resolve('src/content/blog/tools/debugging', series);
  for (const file of readdirSync(dir).filter(n => n.endsWith('.md'))) {
    const source = readFileSync(join(dir, file), 'utf8');
    const destination = join(lab, series, file.slice(0, 9));
    mkdirSync(destination, { recursive: true });
    for (const [, name, body] of source.matchAll(/^```[\w+]+ title="([^"]+)"\n([\s\S]*?)^```/gm)) {
      mkdirSync(resolve(destination, name, '..'), { recursive: true });
      writeFileSync(join(destination, name), body);
    }
  }
}
writeFileSync(join(lab, 'run.py'), String.raw`import pathlib,subprocess,os,json,shutil,sys
root=pathlib.Path('/mnt/memory-review')
results=[]
def run(args,cwd=root,expected=0,match=None,options=None):
 env=os.environ.copy()
 for key in ['ASAN_OPTIONS','UBSAN_OPTIONS','TSAN_OPTIONS','LSAN_OPTIONS','MSAN_OPTIONS']:env.pop(key,None)
 env.update(options or {})
 r=subprocess.run(args,cwd=cwd,env=env,text=True,capture_output=True,timeout=180)
 out=r.stdout+r.stderr
 results.append({'command':args,'cwd':str(cwd),'status':r.returncode,'output':out})
 (root/'commands.json').write_text(json.dumps(results,indent=2))
 assert (r.returncode==0 if expected==0 else r.returncode!=0),(args,r.returncode,out)
 assert match is None or match in out,(args,match,out)
 print('PASS command:',*args,flush=True)
 return out
run(['uname','-a'])
packages=sorted(str(p) for p in root.glob('*.deb') if not p.name.startswith(('libc6_','libc6-dev_','libc-bin_','libc-dev-bin_')))
if packages:run(['dpkg','-i',*packages],options={'DEBIAN_FRONTEND':'noninteractive'})
run(['valgrind','--version']);run(['g++','--version'])
compiler=shutil.which('clang++') or shutil.which('clang++-19') or shutil.which('g++')
run([compiler,'--version'])
run(['dpkg-query','-W','-f=' + chr(36) + '{Package} ' + chr(36) + '{Version}\n'])
if '--extras-only' in sys.argv:
 p=root/'valgrind'/'chapter05'
 run(['gcc','-g','-O0','suppression-case.c','-o','suppression-case'],p)
 run(['cmake','-S','.','-B','ctest','-G','Ninja'],p);run(['cmake','--build','ctest'],p)
 run(['ctest','--test-dir','ctest','--output-on-failure','--no-tests=error'],p)
 run(['ctest','--test-dir','ctest','-T','memcheck','--output-on-failure'],p,1,'Defects: 1')
 log=(p/'ctest'/'Testing'/'Temporary'/'MemoryChecker.1.log').read_text()
 assert '32 bytes' in log and '16 bytes' in log
 run(['gcc','-g','-O0','ssl.c','-o','ssl','-lssl','-lcrypto'],p)
 run(['valgrind','--leak-check=full','--error-exitcode=97','./ssl'],p)
 flags=['valgrind','--leak-check=full','--show-leak-kinds=all','--error-exitcode=97']
 for name,signature in [('test','uninitialised'),('uninit_write','uninitialised'),('offby1','Invalid write'),('mismatch','Mismatched')]:
  p=root/'valgrind'/'chapter02';source=p/(name+('.cpp' if name=='mismatch' else '.c'))
  run(['g++' if name=='mismatch' else 'gcc','-g','-O0',source.name,'-o',name],p)
  run(flags+['./'+name],p,1,signature)
 p=root/'valgrind'/'chapter03'
 run(['gcc','-g','-O0','kinds.c','-o','kinds'],p)
 out=run(flags+['./kinds'],p,1,'possibly lost')
 for signature in ['definitely lost','indirectly lost','still reachable']:assert signature in out
 p=root/'valgrind'/'chapter04'
 run(['g++','-std=c++17','-g','-O0','-pthread','lockorder.cpp','-o','lockorder'],p)
 run(['valgrind','--tool=helgrind','--error-exitcode=97','./lockorder'],p,1,'lock order')
 run(['valgrind','--tool=drd','--error-exitcode=97','./lockorder'],p)
 p=root/'sanitizers'/'chapter04'
 run([compiler,'-g','-O1','-fsanitize=thread','-pthread','deadlock.cpp','-o','lockorder'],p)
 run(['./lockorder'],p,1,'lock-order-inversion',{'TSAN_OPTIONS':'detect_deadlocks=1:halt_on_error=1'})
 run([compiler,'-g','-O1','-fsanitize=thread','-pthread','-DSCOPED','deadlock.cpp','-o','scoped'],p)
 run(['./scoped'],p,options={'TSAN_OPTIONS':'detect_deadlocks=1:halt_on_error=1'})
 p=root/'sanitizers'/'chapter02'
 run(['g++','-g','-O1','-fsanitize=address','bounds.cpp','-o','gcc-bounds'],p)
 run(['./gcc-bounds'],p,0,'value=42');run(['./gcc-bounds','bad'],p,1,'heap-buffer-overflow')
 run(['g++','-g','-O1','-fsanitize=undefined','overflow.cpp','-o','gcc-overflow'],p)
 run(['./gcc-overflow'],p,1,'signed integer overflow',{'UBSAN_OPTIONS':'halt_on_error=1'})
 print('MEMORY_REVIEW_PASS',flush=True)
 sys.exit(0)
for p in sorted((root/'valgrind').iterdir()):
 for source in list(p.glob('*.c'))+list(p.glob('*.cpp')):
  libs=['-lssl','-lcrypto'] if '#include <openssl/' in source.read_text() else []
  run(['g++' if source.suffix=='.cpp' else 'gcc','-g','-O0','-pthread',source.name,'-o',source.stem,*libs],p)
 n=p.name[-2:]; flags=['valgrind','--error-exitcode=97','--leak-check=full']
 if n=='01':
  run(flags+['./leak'],p,1,'definitely lost');run(flags+['./leak','free'],p)
 if n=='02':
  run(flags+['./bounds'],p);run(flags+['./bounds','bad'],p,1,'Invalid write of size 1')
 if n=='03':
  flags+=['--show-leak-kinds=all']
  run(flags+['./graph','keep'],p,0,'still reachable');run(flags+['./graph','lost'],p,1,'definitely lost');run(flags+['./graph','free'],p)
 if n=='04':
  run(['g++','-g','-O0','-pthread','-DRACY','counter.cpp','-o','racy'],p)
  for tool,signature in [('helgrind','Possible data race'),('drd','Conflicting')]:
   run(['valgrind','--tool='+tool,'--error-exitcode=97','./counter'],p)
   run(['valgrind','--tool='+tool,'--error-exitcode=97','./racy'],p,1,signature)
 if n=='05':
  run(flags+['./suppression-case'],p,1,'definitely lost')
  out=run(flags+['--suppressions=fixture.supp','./suppression-case'],p,1,'32 bytes in 1 blocks are definitely lost')
  assert '16 bytes' in out
  run(flags+['./suppression-case','clean'],p)
 print('PASS Valgrind '+n,flush=True)
for p in sorted((root/'sanitizers').iterdir()):
 def build(src,name,flags):run([compiler,'-std=c++17','-pthread','-g','-O1','-fno-omit-frame-pointer',*flags,src,'-o',name],p)
 n=p.name[-2:]
 if n=='01':
  build('publication.cpp','publication',['-fsanitize=thread']);run(['./publication'],p,0,'data=42')
 if n=='02':
  build('bounds.cpp','bounds',['-fsanitize=address']);run(['./bounds'],p,0,'value=42');run(['./bounds','bad'],p,1,'heap-buffer-overflow')
  build('overflow.cpp','overflow',['-fsanitize=undefined']);run(['./overflow'],p,0,'continued');run(['./overflow'],p,1,'signed integer overflow',{'UBSAN_OPTIONS':'halt_on_error=1'})
 if n=='03':
  build('leak-check.cpp','leak-check',['-fsanitize=leak']);run(['./leak-check'],p,0,'reachable=0 after=1',{'LSAN_OPTIONS':'leak_check_at_exit=0'});run(['./leak-check','free'],p,0,'reachable=0 after=0',{'LSAN_OPTIONS':'leak_check_at_exit=0'})
 if n=='04':
  build('publication-race.cpp','race',['-fsanitize=thread']);run(['./race'],p,1,'ThreadSanitizer: data race',{'TSAN_OPTIONS':'halt_on_error=1'})
  build('publication-race.cpp','safe',['-fsanitize=thread','-DSAFE']);run(['./safe'],p,0,'data=42',{'TSAN_OPTIONS':'halt_on_error=1'})
 if n=='05':
  for preset in ['release','asan','tsan']:
   run(['cmake','--preset',preset,'-DCMAKE_CXX_COMPILER='+compiler],p);run(['cmake','--build','--preset',preset],p)
   run(['ctest','--test-dir','build/release','--output-on-failure','--no-tests=error'] if preset=='release' else ['ctest','--preset',preset,'--no-tests=error'],p)
 if n=='05' and 'clang' in compiler:
  run(['cmake','-S','.','-B','build/msan','-G','Ninja','-DENABLE_MSAN=ON','-DCMAKE_CXX_COMPILER='+compiler],p)
  run(['cmake','--build','build/msan'],p)
  run(['ctest','--test-dir','build/msan','--output-on-failure','--no-tests=error'],p)
  (p/'msan-input.c').write_text('#include <stdlib.h>\nint main(int argc,char**argv){int *p=malloc(sizeof(int)); if(argc>1)*p=0; volatile int v=*p; free(p); return v>0;}\n')
  run([compiler,'-x','c','-g','-O0','-fsanitize=memory','msan-input.c','-o','msan-input'],p)
  run(['./msan-input'],p,1,'MemorySanitizer: use-of-uninitialized-value')
  run(['./msan-input','clean'],p)
 print('PASS Sanitizers '+n,flush=True)
print('MEMORY_REVIEW_PASS',flush=True)
`);
const disk = join(lab, 'guest.qcow2');
assert.ok(!existsSync(disk),'Choose a new MEMORY_REVIEW_WORK directory for each run; existing guest disk is preserved.');
const create = spawnSync('qemu-img', ['create', '-f', 'qcow2', '-F', 'qcow2', '-b', process.env.MEMORY_REVIEW_BASE ?? '/private/tmp/recipes-linux-guest-20261129/review.qcow2', disk], { encoding: 'utf8' });
assert.equal(create.status, 0, create.stderr);
const args = ['-machine','virt','-accel','tcg,thread=multi','-cpu','max','-smp','4','-m','4g','-nographic','-monitor','none','-nic','none','-bios','/opt/homebrew/share/qemu/edk2-aarch64-code.fd','-drive','if=none,id=os,format=qcow2,file='+disk,'-device','virtio-blk-pci,drive=os','-virtfs','local,id=reviewout,path='+lab+',security_model=none,mount_tag=reviewout'];
writeFileSync(join(lab,'args.json'),JSON.stringify(args,null,2));
const child=spawn('qemu-system-aarch64',args,{stdio:['pipe','pipe','pipe']});
let output='',login=false,sent=false,shutdown=false,expired=false;
const timer=setTimeout(()=>{expired=true;child.kill('SIGTERM');},900000);
function collect(chunk){
 output+=chunk.toString();writeFileSync(join(lab,'serial.log'),output);
 if(!login&&/login:/.test(output)){login=true;child.stdin.write('root\n');}
 if(login&&!sent&&/root@[^\r\n]*#/.test(output)){
  sent=true;child.stdin.write('mkdir -p /mnt/memory-review; mount -t 9p -o trans=virtio,version=9p2000.L reviewout /mnt/memory-review; python3 /mnt/memory-review/run.py'+(process.argv.includes('--extras-only')?' --extras-only':'')+'; echo MEMORY_RC=$?\n');
 }
 if(!shutdown&&/\r?\nMEMORY_RC=\d/.test(output)){shutdown=true;child.stdin.write('poweroff\n');}
}
child.stdout.on('data',collect);child.stderr.on('data',collect);
let status;try{status=await new Promise((ok,fail)=>{child.on('error',fail);child.on('close',ok);});}finally{clearTimeout(timer);}
assert.ok(!expired,'guest timeout');assert.equal(status,0,output.slice(-4000));
assert.ok(output.includes('MEMORY_REVIEW_PASS'),output.slice(-3000));assert.ok(output.includes('MEMORY_RC=0'),output.slice(-3000));assert.ok(output.includes('reboot: Power down'),output.slice(-3000));
console.log('PASS: actual Linux memory-tool '+(process.argv.includes('--extras-only')?'supplemental contracts':'Valgrind five chapters and Sanitizers five chapters')+'; normal poweroff. Evidence: '+lab);
