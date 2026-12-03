import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const work=mkdtempSync(join(tmpdir(),'dwarf-contracts-'));
function run(command,args){
 const r=spawnSync(command,args,{cwd:work,encoding:'utf8'});assert.ifError(r.error);
 const output=(r.stdout??'')+(r.stderr??'');console.log('$',command,...args,'\n'+output);
 assert.equal(r.status,0,output);return output;
}
console.log('Workspace: '+work);
const article=readFileSync(new URL('../src/content/blog/tools/debugging/dwarf-elf/chapter05-cfi-eh-frame.md',import.meta.url),'utf8');
const source=[...article.matchAll(/^```\w+ title="([^"]+)"\n([\s\S]*?)^```/gm)];
for(const [,name,body]of source)writeFileSync(join(work,name),body);
run(process.env.DWARF_CC??'clang',['--target=x86_64-unknown-linux-gnu','-c','rules.S','-o','rules.o']);
writeFileSync(join(work,'contracts.py'),String.raw`from io import BytesIO
from types import SimpleNamespace
from elftools.dwarf.structs import DWARFStructs
from elftools.dwarf.locationlists import LocationLists,BaseAddressEntry,LocationEntry
from elftools.elf.elffile import ELFFile
from elftools.dwarf.callframe import FDE,RegisterRule
s=DWARFStructs(little_endian=True,dwarf_format=32,address_size=8,dwarf_version=5)
raw=bytes([6])+int(0x1000).to_bytes(8,'little')+bytes([4,1,3,1,0x50,5,1,0x51,0])
entries=LocationLists(BytesIO(raw),s,version=5).get_location_list_at_offset(0,SimpleNamespace(cu=None))
assert isinstance(entries[0],BaseAddressEntry) and entries[0].base_address==0x1000
assert entries[1].begin_offset==1 and entries[1].end_offset==3
assert entries[2].begin_offset==entries[2].end_offset==-1
def at(pc):
 base=0;default=None
 for e in entries:
  if isinstance(e,BaseAddressEntry):base=e.base_address
  elif e.begin_offset==e.end_offset==-1:default=e.loc_expr
  elif (0 if e.is_absolute else base)+e.begin_offset<=pc<(0 if e.is_absolute else base)+e.end_offset:return e.loc_expr
 return default
assert at(0x1002)==[0x50] and at(0x2000)==[0x51]
for version,reg in [(1,bytes([0x80])),(3,bytes([0x80,1]))]:
 raw=(0).to_bytes(4,'little')+(0).to_bytes(4,'little')+bytes([version,0,1,0x78])+reg
 stream=BytesIO(raw);h=s.Dwarf_CIE_header.parse_stream(stream)
 assert h.return_address_register==128 and stream.tell()==len(raw)
with open('rules.o','rb') as f:
 dwarf=ELFFile(f).get_dwarf_info()
 rows=next(e for e in dwarf.EH_CFI_entries() if isinstance(e,FDE)).get_decoded().table
 assert len(rows)>=2 and rows[0]['cfa']==rows[1]['cfa']
 assert rows[0][3].type==RegisterRule.UNDEFINED and rows[1][3].type==RegisterRule.SAME_VALUE
print('PASS: current location base + default fallback, version-dependent CIE return register, register-only CFI row change')
`);
assert.match(run('python3',['contracts.py']),/PASS:/);
if(process.platform==='darwin'){
 const text=readFileSync(new URL('../src/content/blog/tools/debugging/dwarf-elf/chapter06-split-dwarf-tools.md',import.meta.url),'utf8');
 const body=text.match(/^```c title="tools.c"\n([\s\S]*?)^```/m)[1];writeFileSync(join(work,'tools.c'),body);
 const compiler=process.env.DWARF_CC??'clang';
 assert.match(run(compiler,['-g','-O2','tools.c','-o','one-shot','-###']),/dsymutil/);
 run(compiler,['-g','-O2','tools.c','-o','one-shot']);run(join(work,'one-shot'),[]);
 assert.match(run('llvm-dwarfdump',['--debug-info','one-shot.dSYM/Contents/Resources/DWARF/one-shot']),/DW_TAG_compile_unit/);
 assert.match(run('dsymutil',['-o','late.dSYM','one-shot']),/unable to open object file|no debug symbols/);
 assert.doesNotMatch(run('llvm-dwarfdump',['--debug-info','late.dSYM/Contents/Resources/DWARF/one-shot']),/DW_TAG_compile_unit/);
 console.log('PASS: clang one-shot automatic dSYM versus later reconstruction with missing temporary objects');
}
console.log('PASS DWARF contracts');
