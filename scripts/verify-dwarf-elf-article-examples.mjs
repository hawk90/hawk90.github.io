import assert from 'node:assert/strict';import{spawnSync}from'node:child_process';import{mkdirSync,mkdtempSync,readFileSync,writeFileSync}from'node:fs';import{tmpdir}from'node:os';import{dirname,join}from'node:path';
const names={'01':'elf-overview','02':'dwarf-overview','03':'debug-line','04':'debug-loc','05':'cfi-eh-frame','06':'split-dwarf-tools'};
const chapter=process.argv[2];assert.ok(names[chapter]);const work=mkdtempSync(join(tmpdir(),'dwarf-elf-ch'+chapter+'-'));
const article=readFileSync(`src/content/blog/tools/debugging/dwarf-elf/chapter${chapter}-${names[chapter]}.md`,'utf8');
const blocks=[...article.matchAll(/^```[\w+]+ title="([^"]+)"\n([\s\S]*?)^```/gm)];assert.ok(blocks.length);assert.equal(new Set(blocks.map(b=>b[1])).size,blocks.length);
for(const[,p,t]of blocks){mkdirSync(dirname(join(work,p)),{recursive:true});writeFileSync(join(work,p),t);}
function run(cmd,args,{fail}={}){const r=spawnSync(cmd,args,{cwd:work,encoding:'utf8',timeout:30000});const out=(r.stdout??'')+(r.stderr??'');console.log(`$ ${cmd} ${args.join(' ')}\n${out.trim()}\nstatus=${r.status} signal=${r.signal}`);if(r.error)throw r.error;if(fail){assert.notEqual(r.status,0);assert.match(out,fail);}else assert.equal(r.status,0,out);return out;}
const clang=process.env.DWARF_CC??'clang';const compile=(src,out,flags=[])=>run(clang,['--target=x86_64-unknown-linux-gnu','-g','-O0',...flags,'-c',src,'-o',out]);
console.log('Workspace: '+work);run(clang,['--version']);run('llvm-dwarfdump',['--version']);
if(chapter==='01'){
 compile('sections.c','sections.o');const headers=run('llvm-readelf',['-h','-S','-s','-r','sections.o']);for(const p of [/ELF64/,/REL \(Relocatable file\)/,/\.bss\s+NOBITS/,/UND external/,/compute/,/initialized/])assert.match(headers,p);
 assert.match(run('llvm-readelf',['-l','sections.o']),/There are no program headers/);
 writeFileSync(join(work,'invalid.o'),'invalid');run('llvm-readelf',['-h','invalid.o'],{fail:/not recognized|Invalid|invalid|too small/});
}
if(chapter==='02'){
 compile('types.c','types.o',['-gdwarf-5']);
 const info=run('llvm-dwarfdump',['--debug-info','--show-form','types.o']);assert.match(info,/format = DWARF32/);assert.match(info,/DW_TAG_structure_type/);assert.match(info,/DW_AT_data_member_location/);
 run('llvm-dwarfdump',['--verify','types.o']);
 compile('types.c','types64.o',['-gdwarf-5','-gdwarf64']);assert.match(run('llvm-dwarfdump',['--debug-info','types64.o']),/format = DWARF64/);
 run(clang,['-std=c11','-Wall','-Wextra','-Werror','uleb.c','-o','uleb']);assert.match(run(join(work,'uleb'),[]),/checks passed/);
}
if(chapter==='03'){
 for(const version of [4,5]){
  compile('lines.c','lines'+version+'.o',['-gdwarf-'+version]);run('llvm-dwarfdump',['--verify','lines'+version+'.o']);
  assert.match(run('python3',['decode-line.py','lines'+version+'.o','0']),/lines.c:1/);
  run('python3',['decode-line.py','lines'+version+'.o','0xffff'],{fail:/not found/});
 }
 run('llvm-dwarfdump',['--debug-line','lines5.o']);
 run('python3',['-c',"import runpy; m=runpy.run_path('decode-line.py'); f=m['file_index']; assert f(4,1)==0 and f(5,0)==0 and f(5,1)==1; print('index boundaries passed')"]);
}
if(chapter==='04'){
 for(const version of [4,5])for(const level of [0,2]){
  const obj='locals'+version+level+'.o';compile('locals.c',obj,['-gdwarf-'+version,'-O'+level]);run('llvm-dwarfdump',['--verify',obj]);
  const output=run('python3',['locations.py',obj]);assert.match(output,/global LocationExpr/);assert.match(output,/tracked (LocationExpr|list)/);
 }
 run('llvm-dwarfdump',['--debug-info','--debug-loclists','locals52.o']);
 assert.match(run('python3',['expr-bytes.py']),/typed size=4 type_offset=64/);
}
if(chapter==='05'){
 run(clang,['--target=x86_64-unknown-linux-gnu','-c','rules.S','-o','rules.o']);
 const frame=run('llvm-dwarfdump',['--eh-frame','rules.o']);assert.match(frame,/DW_CFA_undefined/);assert.match(frame,/DW_CFA_same_value/);
 assert.match(run('python3',['cfi.py','rules.o']),/undefined and same_value remain distinct/);
}
if(chapter==='06'){
 // Needs arm-none-eabi-gcc with newlib and KERNEL=<FreeRTOS-Kernel V11.2.0 directory>; GDB=<path> adds the debugger checks.
 assert.ok(process.env.KERNEL,'set KERNEL to a FreeRTOS-Kernel V11.2.0 directory');
 const builds={none:[],full:['-g'],g3:['-g3'],gz:['-g','-gz=zlib'],split:['-g','-gsplit-dwarf'],line:['-g1']};
 const elf=name=>readFileSync(join(work,name));
 for(const[name,flags]of Object.entries(builds)){
  run('sh',['build.sh',name,...flags]);
  run('arm-none-eabi-objcopy',['-O','binary','-R','.note.gnu.build-id',`${name}/app.elf`,`${name}/app.bin`]);
  assert.ok(elf(`${name}/app.bin`).length>20000&&elf(`${name}/app.bin`).equals(elf('none/app.bin')),name+': code changed');
 }
 const size=name=>elf(`${name}/app.elf`).length;
 assert.ok(size('none')<size('line')&&size('line')<size('gz')&&size('gz')<size('split')&&size('split')<size('full')&&size('full')<size('g3'));
 run('llvm-dwp',['-e','split/app.elf','-o','split/app.elf.dwp']);assert.ok(size('split')+elf('split/app.elf.dwp').length>size('full'));
 const sizes=run('python3',['func-size.py','full/app.elf']);assert.match(sizes,/532 prvTimerTask/);assert.match(sizes,/138 functions, 15 named through another DIE/);
 assert.equal(run('python3',['func-size.py','gz/app.elf']),sizes);assert.equal(run('python3',['func-size.py','line/app.elf']),sizes);
 run('python3',['func-size.py','none/app.elf'],{fail:/no DWARF/});run('python3',['func-size.py','split/app.elf'],{fail:/skeleton units only/});
 run('llvm-dwarfdump',['--verify','full/app.elf'],{fail:/Call site nested entry/});
 const id=run('sh',['release.sh','full/app.elf','symbols']).trim();
 assert.ok(elf(`symbols/.build-id/${id.slice(0,2)}/${id.slice(2)}.debug`).length>100000);
 run('sh',['release.sh','full/app.elf.stripped','symbols'],{fail:/no \.debug_info/});run('sh',['release.sh','none/app.elf','symbols'],{fail:/no \.debug_info/});
 const address=(script,out)=>{run('arm-none-eabi-gcc',['-mcpu=cortex-m4','-mthumb','-nostdlib','-e','main','-T',script,'-Wl,--build-id=sha1','vectors.c','-o',out]);return run('arm-none-eabi-readelf',['-SW',out]).match(/\.isr_vector\s+PROGBITS\s+(\w+)/)[1];};
 assert.equal(address('flash.ld','moved.elf'),'08000024');
 const vector='  .isr_vector : { KEEP(*(.isr_vector)) } > FLASH\n',note='  .note.gnu.build-id : { KEEP(*(.note.gnu.build-id)) } > FLASH\n';
 assert.ok(article.includes(vector+note));
 writeFileSync(join(work,'fixed.ld'),elf('flash.ld').toString().replace(vector,vector+note));assert.equal(address('fixed.ld','fixed.elf'),'08000000');
 if(process.env.GDB){
  const gdb=(file,...args)=>run(process.env.GDB,['-q','-nx','-batch',...args,'-ex','ptype struct sample','-ex','echo end\\n',file]);
  assert.match(gdb('full/app.elf'),/celsius_x10/);assert.match(gdb('gz/app.elf'),/celsius_x10/);assert.match(gdb('line/app.elf'),/No struct type/);
  assert.match(gdb('full/app.elf.stripped'),/No struct type/);assert.match(gdb('full/app.elf.stripped','-iex',`set debug-file-directory ${join(work,'symbols')}`),/celsius_x10/);
  run('rm',['split/main.dwo']);assert.match(gdb('split/app.elf'),/celsius_x10/);
  run('mv',['split/app.elf.dwp','split/other.dwp']);assert.match(gdb('split/app.elf'),/Could not find DWO CU/);
 }else console.log('SKIPPED debugger checks: GDB is not set');
}
console.log(`PASS DWARF ELF chapter ${chapter}`);
