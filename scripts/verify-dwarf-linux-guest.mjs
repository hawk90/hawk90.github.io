import assert from 'node:assert/strict';
import {spawn,spawnSync} from 'node:child_process';
import {mkdirSync,readFileSync,writeFileSync,readdirSync,existsSync,copyFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
const lab=resolve(process.env.DWARF_REVIEW_WORK??'/private/tmp/dwarf-gdb-review-20261201/linux');
mkdirSync(lab,{recursive:true});
for(const name of readdirSync(resolve('src/content/blog/tools/debugging/dwarf-elf'))){
 if(!name.endsWith('.md'))continue;
 const dir=join(lab,name.slice(0,9));mkdirSync(dir,{recursive:true});
 const source=readFileSync(resolve('src/content/blog/tools/debugging/dwarf-elf',name),'utf8');
 for(const [,file,body] of source.matchAll(/^```[\w+]+ title="([^"]+)"\n([\s\S]*?)^```/gm))writeFileSync(join(dir,file),body);
}
const packages=resolve(process.env.DWARF_REVIEW_PACKAGES??join(lab,'..'));
for(const name of readdirSync(packages).filter(n=>n.endsWith('.deb')))copyFileSync(join(packages,name),join(lab,name));
writeFileSync(join(lab,'run.py'),String.raw`import pathlib,subprocess,os,json,shutil
from elftools.elf.elffile import ELFFile
root=pathlib.Path('/mnt/dwarf-review');records=[]
def run(args,cwd=root,expected=0,match=None):
 env=os.environ.copy();env['DEBUGINFOD_URLS']=''
 r=subprocess.run(args,cwd=cwd,env=env,text=True,capture_output=True,timeout=120)
 out=r.stdout+r.stderr;records.append({'command':args,'cwd':str(cwd),'status':r.returncode,'output':out})
 (root/'commands.json').write_text(json.dumps(records,indent=2))
 assert (r.returncode==0 if expected==0 else r.returncode!=0),(args,r.returncode,out)
 assert match is None or match in out,(args,out)
 print('PASS command:',*args,flush=True);return out
def gdb(file,commands,cwd,expected=0,match=None):
 args=['gdb','-q','-nx','-batch','-iex','set debuginfod enabled off',file]
 for c in commands:args+=['-ex',c]
 return run(args,cwd,expected,match)
run(['uname','-a']);run(['gcc','--version']);run(['gdb','--version'])
packages=sorted(str(p)for p in root.glob('*.deb'))
if packages:run(['dpkg','-i',*packages])
run(['dwz','--version'])
p=root/'chapter01'
(p/'ext.c').write_text('int compute(int); int external(int x){return x*2;} int main(void){return compute(1)!=9;}\n')
for name,flags,kind in [('pie',[],'DYN'),('exec',['-no-pie'],'EXEC')]:
 run(['gcc','-g','-O0',*flags,'sections.c','ext.c','-o',name],p);run(['./'+name],p)
 run(['readelf','-h',name],p,match=kind)
run(['gcc','-g','-O0','-shared','-fPIC','sections.c','ext.c','-o','libsample.so'],p)
run(['readelf','-h','libsample.so'],p,match='DYN')
with open(p/'exec','rb') as f:
 elf=ELFFile(f);sym=elf.get_section_by_name('.symtab').get_symbol_by_name('compute')[0];vma=sym['st_value']
 text=elf.get_section_by_name('.text');offset=text['sh_offset']+vma-text['sh_addr']
assert vma!=offset
run(['addr2line','-e','exec',hex(vma)],p,match='sections.c:')
assert '??' in run(['addr2line','-e','exec',hex(offset)],p)
p=root/'chapter02'
(p/'sq.c').write_text('int sq(int v){return v*v;}\n');(p/'main.c').write_text('int sq(int);int main(void){return sq(7)!=49;}\n')
run(['gcc','-g','-gdwarf-4','-O0','-c','sq.c','-o','sq.o'],p);run(['gcc','-g','-gdwarf-5','-O0','-c','main.c','-o','main.o'],p)
run(['gcc','sq.o','main.o','-o','mixed'],p)
with open(p/'mixed','rb') as f:assert sorted(cu['version']for cu in ELFFile(f).get_dwarf_info().iter_CUs())==[4,5]
gdb('mixed',['break sq','run','print v','info source'],p,match='$1 = 7')
p=root/'chapter04'
for version in [4,5]:
 for level in [0,2]:
  obj='locals'+str(version)+str(level)+'.o'
  run(['gcc','-g','-gdwarf-'+str(version),'-O'+str(level),'-c','locals.c','-o',obj],p)
  run(['python3','locations.py',obj],p,match='global LocationExpr')
p=root/'chapter05'
run(['gcc','-g','-O2','-fomit-frame-pointer','-rdynamic','bt.c','-o','bt'],p)
out=gdb('bt',['break h','run','bt'],p)
for n in ['h (','g (','f (','main (']:assert n in out,(n,out)
run(['./bt'],p)
p=root/'chapter06'
for i in [2,3,4]:(p/('u'+str(i)+'.c')).write_text((p/'u1.c').read_text().replace('u1(', 'u'+str(i)+'(').replace(' + 1;', ' + '+str(i)+';'))
run(['gcc','-g','-O0','bigmain.c','u1.c','u2.c','u3.c','u4.c','-o','shared'],p);run(['./shared'],p)
shutil.copy2(p/'shared',p/'shared.orig')
def metrics(name):
 with open(p/name,'rb') as f:
  elf=ELFFile(f);return {'fileSize':(p/name).stat().st_size,'debugInfo':elf.get_section_by_name('.debug_info')['sh_size'],'debugAbbrev':elf.get_section_by_name('.debug_abbrev')['sh_size'],'structures':sum(d.tag=='DW_TAG_structure_type'for cu in elf.get_dwarf_info().iter_CUs()for d in cu.iter_DIEs())}
before=metrics('shared');run(['dwz','shared'],p);after=metrics('shared')
assert after['debugInfo']<before['debugInfo'] and after['structures']<before['structures']
(root/'dwz-metrics.json').write_text(json.dumps({'before':before,'after':after},indent=2))
run(['readelf','-SW','shared.orig'],p);run(['readelf','-SW','shared'],p);run(['readelf','--debug-dump=info','shared'],p)
(p/'foo.c').write_text('struct point { int x, y; };\n__attribute__((noinline)) int dist(struct point p) { return p.x * p.x + p.y * p.y; }\nint main(void) { struct point p = {3, 4}; return dist(p) == 25 ? 0 : 1; }\n')
run(['gcc','-g','-O0','-gdwarf-5','-gsplit-dwarf','-c','foo.c','-o','foo.o'],p);run(['gcc','foo.o','-o','split'],p)
gdb('split',['break dist','run','print p'],p,match='x = 3, y = 4')
(p/'foo.dwo').rename(p/'foo.dwo.hidden')
out=gdb('split',['info sources'],p,match='Could not find DWO CU')
assert '.dwo' in out
(p/'foo.dwo.hidden').rename(p/'foo.dwo')
run(['gcc','-g','-O0','foo.c','-o','debuglink'],p)
run(['objcopy','--only-keep-debug','debuglink','debuglink.debug'],p);run(['strip','--strip-debug','debuglink'],p);run(['objcopy','--add-gnu-debuglink=debuglink.debug','debuglink'],p)
gdb('debuglink',['break dist','run','print p'],p,match='x = 3, y = 4')
with open(p/'debuglink.debug','ab') as f:f.write(b'changed CRC')
out=gdb('debuglink',['info sources'],p,expected=1)
assert 'CRC' in out or 'crc' in out,out
print('DWARF_REVIEW_PASS',flush=True)
`);
const disk=join(lab,'guest.qcow2');assert.ok(!existsSync(disk),'Use a new DWARF_REVIEW_WORK; existing disk is preserved.');
const base=process.env.DWARF_REVIEW_BASE??'/private/tmp/build-series-review-20261201/memory-guest-clang/guest.qcow2';
const created=spawnSync('qemu-img',['create','-f','qcow2','-F','qcow2','-b',base,disk],{encoding:'utf8'});assert.equal(created.status,0,created.stderr);
const args=['-machine','virt','-accel','tcg,thread=multi','-cpu','max','-smp','4','-m','4g','-nographic','-monitor','none','-nic','none','-bios','/opt/homebrew/share/qemu/edk2-aarch64-code.fd','-drive','if=none,id=os,format=qcow2,file='+disk,'-device','virtio-blk-pci,drive=os','-virtfs','local,id=reviewout,path='+lab+',security_model=none,mount_tag=reviewout'];
writeFileSync(join(lab,'args.json'),JSON.stringify(args,null,2));
const child=spawn('qemu-system-aarch64',args,{stdio:['pipe','pipe','pipe']});let output='',login=false,sent=false,shutdown=false,expired=false;
const timer=setTimeout(()=>{expired=true;child.kill('SIGTERM');},900000);
function collect(b){output+=b.toString();writeFileSync(join(lab,'serial.log'),output);
 if(!login&&/login:/.test(output)){login=true;child.stdin.write('root\n');}
 if(login&&!sent&&/root@[^\r\n]*#/.test(output)){sent=true;child.stdin.write('mkdir -p /mnt/dwarf-review; mount -t 9p -o trans=virtio,version=9p2000.L reviewout /mnt/dwarf-review; python3 /mnt/dwarf-review/run.py; echo DWARF_RC=$?\n');}
 if(!shutdown&&/\r?\nDWARF_RC=\d/.test(output)){shutdown=true;child.stdin.write('poweroff\n');}
}
child.stdout.on('data',collect);child.stderr.on('data',collect);
let code;try{code=await new Promise((ok,fail)=>{child.on('error',fail);child.on('close',ok);});}finally{clearTimeout(timer);}
assert.ok(!expired,'guest timeout');assert.equal(code,0,output.slice(-3000));assert.ok(output.includes('DWARF_REVIEW_PASS'),output.slice(-3000));assert.ok(output.includes('reboot: Power down'),output.slice(-3000));
console.log('PASS Linux DWARF runtime, mixed versions, unwind, split/debuglink, dwz; normal poweroff. Evidence: '+lab);
