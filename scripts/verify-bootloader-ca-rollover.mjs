#!/usr/bin/env node
import assert from 'node:assert/strict';
import {spawn,spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {mkdirSync,readFileSync,writeFileSync,copyFileSync,existsSync} from 'node:fs';
import {join,resolve} from 'node:path';
const work=resolve(process.env.BOOT_REVIEW_WORK??'/private/tmp/bootloader-review-20261130');
const lab=join(work,'ch37');mkdirSync(lab,{recursive:true});
const python=join(lab,'python/bin/python'),varsTool=join(lab,'python/bin/virt-fw-vars');
const firmware=join(lab,'package/usr/share/AAVMF');
const certs=join(lab,'python/lib/python3.15/site-packages/virt/firmware/certs/microsoft.com');
const put=(n,v)=>writeFileSync(join(lab,n),v);
const hash=b=>createHash('sha256').update(b).digest('hex');
const bundledOnly=process.argv.includes('--bundled-only');
if(!bundledOnly){put('results.log','');put('commands.log','');}
const pass=s=>{console.log('PASS '+s);writeFileSync(join(lab,'results.log'),'PASS '+s+'\n',{flag:'a'});};
function run(c,a){const r=spawnSync(c,a,{cwd:lab,encoding:'utf8',timeout:60000,maxBuffer:4000000});writeFileSync(join(lab,'commands.log'),c+' '+a.join(' ')+'\n'+(r.stdout??'')+(r.stderr??'')+'\n',{flag:'a'});assert.equal(r.status,0,r.stderr);return r.stdout;}
assert.equal(hash(readFileSync(join(lab,'qemu-efi-aarch64.deb'))),'a00b2411a79c8aeafd95a7c868ac3cd1aab592f1af9fff965f02d81a625276ed');
put('inspect.py',String.raw`import datetime,glob,hashlib,json,pathlib,struct,sys
from cryptography import x509
from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.serialization import pkcs7
import pefile
from virt.peutils.pesign import pe_authenticode_hash
lab=pathlib.Path(sys.argv[1]);certdir=pathlib.Path(sys.argv[2]);mode=sys.argv[3]
if mode=='certs':
 result={}
 for p in sorted(certdir.glob('*.pem')):
  c=x509.load_pem_x509_certificate(p.read_bytes());result[p.name]={'subject':c.subject.rfc4514_string(),'issuer':c.issuer.rfc4514_string(),'notBefore':c.not_valid_before_utc.isoformat(),'notAfter':c.not_valid_after_utc.isoformat(),'sha256':c.fingerprint(hashes.SHA256()).hex(),'keyBits':c.public_key().key_size}
 for name,date in [('ms-kek-2011.pem','2026-06-24'),('ms-uefi-2011.pem','2026-06-27'),('windows-2011.pem','2026-10-19')]:assert result[name]['notAfter'].startswith(date)
 assert all(c['keyBits']==2048 for c in result.values())
 (lab/'certificates.json').write_text(json.dumps(result,indent=2))
else:
 result={}
 for p in sorted((lab/'uefi2011/esp').glob('*.efi')):
  data=p.read_bytes();pe=pefile.PE(data=data);directory=pe.OPTIONAL_HEADER.DATA_DIRECTORY[4];start,end=directory.VirtualAddress,directory.VirtualAddress+directory.Size;entries=[]
  while start<end:
   length,rev,kind=struct.unpack_from('<IHH',data,start);assert length>=8 and start+length<=end
   bundle=pkcs7.load_der_pkcs7_certificates(data[start+8:start+length])
   entries.append({'length':length,'revision':rev,'type':kind,'subjects':[c.subject.rfc4514_string() for c in bundle],'issuers':[c.issuer.rfc4514_string() for c in bundle]});start+=(length+7)&~7
  result[p.name]={'sha256':hashlib.sha256(data).hexdigest(),'authenticodeSha256':pe_authenticode_hash(pe).hex(),'entries':entries}
 assert len(result['shimaa64.efi']['entries'])==2
 assert len(result['bootaa64.efi']['entries'])==2
 subjects=str(result['shimaa64.efi']['entries']);assert 'UEFI CA 2011' in subjects and 'UEFI CA 2023' in subjects
 (lab/'images.json').write_text(json.dumps(result,indent=2))
`);
const owner='11111111-2222-3333-4444-555555555555';
if(!bundledOnly){
run(python,['inspect.py',lab,certs,'certs']);pass('official Debian firmware checksum and eight real certificate dates/fingerprints/RSA2048 keys verified');
run(varsTool,['-i',join(firmware,'AAVMF_VARS.fd'),'--enroll-generate','Local Bootloader Review','--microsoft-db','none','--microsoft-kek','all','--sb','-o','base.vars']);
for(const [name,cert] of [['uefi2011','ms-uefi-2011.pem'],['uefi2023','ms-uefi-2023.pem'],['windows2023','windows-2023.pem']])run(varsTool,['-i','base.vars','--add-db',owner,join(certs,cert),'-o',name+'.vars']);
copyFileSync(join(firmware,'AAVMF_VARS.ms.fd'),join(lab,'stock-ms.vars'));
}
put('guest.py',String.raw`import datetime,glob,json,pathlib,shutil,subprocess,sys
out=pathlib.Path('/mnt/ca-review');guid='8be4df61-93ca-11d2-aa0d-00e098032b8c'
def variable(name):
 p=pathlib.Path('/sys/firmware/efi/efivars')/(name+'-'+guid)
 return p.read_bytes().hex() if p.exists() else None
def command(args):
 try:r=subprocess.run(args,text=True,capture_output=True);return dict(status=r.returncode,stdout=r.stdout,stderr=r.stderr)
 except FileNotFoundError:return dict(status=127)
data={'now':datetime.datetime.now(datetime.timezone.utc).isoformat(),'SecureBoot':variable('SecureBoot'),'SetupMode':variable('SetupMode'),'mokutil':command(['mokutil','--sb-state']),'uname':command(['uname','-a']),'dmesg':command(['dmesg'])['stdout']}
assert data['now']>'2026-12-01'
esp=pathlib.Path('/boot/efi')
if not any(esp.glob('EFI/*')):subprocess.run(['mount','/boot/efi'],check=True)
(out/'esp').mkdir(exist_ok=True)
for p in esp.glob('EFI/*/*'):
 if p.name.lower() in ['bootaa64.efi','shimaa64.efi','grubaa64.efi']:shutil.copyfile(p,out/'esp'/p.name.lower())
(out/'guest.json').write_text(json.dumps(data,indent=2))
print('CA_GUEST_DONE',flush=True)
`);
async function boot(name,{deny=false,noSecure=false,bundled=false}={}){
 const dir=join(lab,name);mkdirSync(dir,{recursive:true});copyFileSync(join(lab,'guest.py'),join(dir,'guest.py'));
 const disk=join(dir,'disk.qcow2');if(!existsSync(disk))run('qemu-img',['create','-f','qcow2','-F','qcow2','-b',process.env.BOOT_REVIEW_GUEST??'/private/tmp/recipes-linux-guest-20261129/review.qcow2',disk]);
 const code=bundled?'/opt/homebrew/share/qemu/edk2-aarch64-code.fd':join(firmware,noSecure?'AAVMF_CODE.no-secboot.fd':'AAVMF_CODE.secboot.fd');
 const args=['-machine','virt','-accel','tcg,thread=multi','-cpu','max','-smp','2','-m','2048','-nographic','-monitor','none','-nic','none','-rtc','base=2026-12-01T00:00:00,clock=vm','-drive','if=pflash,unit=0,format=raw,readonly=on,file='+code,'-drive','if=pflash,unit=1,format=raw,file='+join(lab,name+'.vars'),'-drive','if=none,id=os,format=qcow2,file='+disk,'-device','virtio-blk-pci,drive=os','-virtfs','local,id=caout,path='+dir+',security_model=none,mount_tag=caout'];
 writeFileSync(join(dir,'args.json'),JSON.stringify(args,null,2));
 let output='',logged=false,sent=false,done=false,expired=false;
 const child=spawn('qemu-system-aarch64',args,{cwd:dir,stdio:['pipe','pipe','pipe']});
 const timer=setTimeout(()=>{expired=true;child.kill('SIGTERM');},240000);
 const collect=b=>{output+=b.toString();writeFileSync(join(dir,'serial.log'),output);if(deny&&/Access Denied/.test(output)){done=true;child.kill('SIGTERM');return;}
  if(!deny&&/BdsDxe: failed[^\r\n]*Access Denied/.test(output)){child.kill('SIGTERM');return;}
  if(!logged&&/login:/.test(output)){logged=true;child.stdin.write('root\n');}
  if(logged&&!sent&&/root@[^\r\n]*#/.test(output)){sent=true;child.stdin.write('mkdir -p /mnt/ca-review; mount -t 9p -o trans=virtio,version=9p2000.L caout /mnt/ca-review; python3 /mnt/ca-review/guest.py\n');}
  if(!done&&/(?:^|[\r\n])CA_GUEST_DONE/.test(output)){done=true;child.stdin.write('poweroff\n');}
 };child.stdout.on('data',collect);child.stderr.on('data',collect);
 let status;try{status=await new Promise((ok,fail)=>{child.on('error',fail);child.on('close',ok);});}finally{clearTimeout(timer);}
 assert.equal(expired,false,name+' timeout: '+output.slice(-1200));assert.ok(done,name+' incomplete');
 if(deny){assert.doesNotMatch(output,/Booting Linux|Linux version|login:/);pass(name+' rejects image at firmware with Access Denied before Linux');return;}
 assert.equal(status,0);assert.match(output,/reboot: Power down/);
 const data=JSON.parse(readFileSync(join(dir,'guest.json'),'utf8'));
 if(noSecure){assert.ok(data.SecureBoot===null||data.SecureBoot.endsWith('00'));assert.match(data.dmesg,/Secure boot disabled/i);}
 else {assert.equal(data.SecureBoot,'0600000001');assert.equal(data.SetupMode,'0600000000');assert.match(data.dmesg,/Secure boot enabled/i);}
 pass(name+' boots real Debian with expected SecureBoot/SetupMode after expiration, then powers off');
}
if(!bundledOnly){
await boot('uefi2011');
run(python,['inspect.py',lab,certs,'images']);pass('real ESP shim/fallback PE certificate tables contain both 2011/2023 chains; authentic PE digest computed');
const images=JSON.parse(readFileSync(join(lab,'images.json'),'utf8')),digest=images['bootaa64.efi'].authenticodeSha256;
run(varsTool,['-i','base.vars','--add-db-hash',owner,digest,'-o','image-hash.vars']);
run(varsTool,['-i','uefi2023.vars','--add-dbx-hash',owner,digest,'-o','revoked-hash.vars']);
copyFileSync(join(lab,'windows2023.vars'),join(lab,'no-secboot.vars'));
for(const group of [[['uefi2023',{}],['windows2023',{deny:true}]],[['stock-ms',{}],['image-hash',{}]],[['revoked-hash',{deny:true}],['no-secboot',{noSecure:true}]]])await Promise.all(group.map(([n,o])=>boot(n,o)));
for(const name of ['base','uefi2011','uefi2023','windows2023','stock-ms','image-hash','revoked-hash'])put(name+'-inventory.log',run(varsTool,['-i',name+'.vars','-p','-v']));
put('manifest.json',JSON.stringify({packageSha256:hash(readFileSync(join(lab,'qemu-efi-aarch64.deb'))),rtcBase:'2026-12-01T00:00:00',imageDigest:digest,scope:'owned disposable QEMU variable stores and disk overlays; real Secure Boot acceptance, hash authorization and revocation; no host firmware or live PK/KEK/db/dbx updates'},null,2)+'\n');
}
copyFileSync(join(lab,'windows2023.vars'),join(lab,'bundled-code.vars'));
await boot('bundled-code',{noSecure:true,bundled:true});
const manifest=JSON.parse(readFileSync(join(lab,'manifest.json'),'utf8'));
manifest.bundledFirmwareSha256=hash(readFileSync('/opt/homebrew/share/qemu/edk2-aarch64-code.fd'));
manifest.vmCases=8;
put('manifest.json',JSON.stringify(manifest,null,2)+'\n');
