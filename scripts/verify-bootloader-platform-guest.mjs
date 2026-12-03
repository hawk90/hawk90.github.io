#!/usr/bin/env node
import assert from 'node:assert/strict';
import {spawn, spawnSync} from 'node:child_process';
import {existsSync, mkdirSync, readFileSync, writeFileSync} from 'node:fs';
import {join, resolve} from 'node:path';
const mode=process.argv[2]??'cxl';assert.ok(['cxl','hmat','slit'].includes(mode));
const work=resolve(process.env.BOOT_REVIEW_WORK??'/private/tmp/bootloader-review-20261130');
const lab=join(work,'ch34-36',mode);mkdirSync(lab,{recursive:true});
const put=(name,value)=>writeFileSync(join(lab,name),value);
const overlay=join(lab,'guest.qcow2');
if(!existsSync(overlay)){
 const r=spawnSync('qemu-img',['create','-f','qcow2','-F','qcow2','-b',process.env.BOOT_REVIEW_GUEST??'/private/tmp/recipes-linux-guest-20261129/review.qcow2',overlay],{encoding:'utf8'});assert.equal(r.status,0,r.stderr);
}
put('guest.py',String.raw`import glob,json,os,pathlib,subprocess,sys,time
mode,stage=sys.argv[1:3]
out=pathlib.Path('/mnt/boot-review')
def read(path):
 try:return pathlib.Path(path).read_text().strip()
 except (OSError,UnicodeError):return None
def command(args):
 r=subprocess.run(args,text=True,capture_output=True);return dict(status=r.returncode,stdout=r.stdout,stderr=r.stderr)
def fields(path):
 return {k:read(str(path)+'/'+k) for k in ['start','size','mode','dpa_size','dpa_resource','interleave_ways','interleave_granularity','target_list','locked','ram/size','decoders_committed','commit']}
data={'mode':mode,'stage':stage,'uname':command(['uname','-a']),'nodes':{},'tiers':{},'blocks':len(glob.glob('/sys/devices/system/memory/memory[0-9]*'))}
for node in glob.glob('/sys/devices/system/node/node[0-9]*'):
 data['nodes'][pathlib.Path(node).name]={k:read(node+'/'+k) for k in ['distance','cpulist','meminfo']}
for tier in glob.glob('/sys/devices/virtual/memory_tiering/memory_tier*'):
 data['tiers'][pathlib.Path(tier).name]=read(tier+'/nodelist')
data['access']={p:read(p) for p in glob.glob('/sys/devices/system/node/node*/access*/initiators/*') if pathlib.Path(p).is_file()}
data['demotion_enabled']=read('/sys/kernel/mm/numa/demotion_enabled')
data['online_policy']=read('/sys/devices/system/memory/auto_online_blocks')
data['config']=read('/boot/config-'+os.uname().release)
data['zoneinfo']=read('/proc/zoneinfo');data['iomem']=read('/proc/iomem')
data['acpi_tables']=sorted(p.name for p in pathlib.Path('/sys/firmware/acpi/tables').iterdir())
for name in ['CEDT','SRAT','SLIT','HMAT']:
 p=pathlib.Path('/sys/firmware/acpi/tables')/name
 if p.exists():(out/(name+'.bin')).write_bytes(p.read_bytes())
if mode=='cxl':
 for module in ['cxl_acpi','cxl_pci']:command(['modprobe',module])
 command(['udevadm','settle']);time.sleep(1)
 D=pathlib.Path('/sys/bus/cxl/devices')
 data['cxl_before']={p.name:fields(p) for p in D.iterdir()}
 roots=[p for p in D.glob('decoder*') if (p/'create_ram_region').exists()];assert len(roots)==1
 root=roots[0];R=read(root/'create_ram_region');(root/'create_ram_region').write_text(R)
 region=D/R
 try:(region/'commit').write_text('1');data['not_ready_errno']=0
 except OSError as error:data['not_ready_errno']=error.errno
 assert data['not_ready_errno']==6
 assert 'Failed to synchronize CPU cache state' not in command(['dmesg'])['stdout']
 endpoints=[p for p in D.glob('decoder*') if (p/'dpa_size').exists()];endpoint=sorted(endpoints)[0]
 for path,value in [(region/'interleave_ways','1'),(region/'interleave_granularity','256'),(region/'size','0x10000000'),(endpoint/'mode','ram'),(endpoint/'dpa_size','0x10000000'),(region/'target0',endpoint.name)]:path.write_text(value)
 data['region']=R;data['endpoint']=endpoint.name;data['region_resource']=read(region/'resource');data['region_size']=read(region/'size')
 try:(region/'commit').write_text('1');data['commit_errno']=0
 except OSError as error:data['commit_errno']=error.errno
 assert data['commit_errno']==6,data['commit_errno']
 assert read(region/'commit')=='0'
 data['cxl_after']={p.name:fields(p) for p in D.iterdir()}
 assert all(v['decoders_committed'] in [None,'0'] for v in data['cxl_after'].values())
 data['dax_devices']=glob.glob('/sys/bus/dax/devices/*')
 assert 'Failed to synchronize CPU cache state' in command(['dmesg'])['stdout']
 assert int(read(region/'size'),0)==0x10000000
 assert int(read(endpoint/'dpa_size'),0)==0x10000000
 assert not data['dax_devices']
 data['passes']=['real CEDT/sysfs enumeration','real region allocation followed by ENXIO and uncommitted decoder/no dax']
else:
 assert data['nodes']['node0']['distance']=='10 40'
 assert data['nodes']['node1']['distance']=='40 10'
 if mode=='hmat':
  assert data['tiers']=={'memory_tier4':'0','memory_tier54':'1'},data['tiers']
  assert read('/sys/devices/system/node/node1/access0/initiators/read_latency')=='300'
  assert read('/sys/devices/system/node/node1/access0/initiators/read_bandwidth')=='5120'
 else:assert data['tiers']=={'memory_tier4':'0-1'},data['tiers']
 if stage=='before':
  pathlib.Path('/sys/devices/system/memory/auto_online_blocks').write_text('online_movable')
 else:
  before=json.loads((out/'before.json').read_text());assert data['blocks']==before['blocks']
  assert '# CONFIG_ACPI_HOTPLUG_MEMORY is not set' in data['config']
 data['passes']=['real SLIT distance and '+mode+' memory tiers']
 if stage=='after':data['passes'].append('QEMU DIMM attached but guest block count unchanged with missing ACPI memory hotplug driver')
data['dmesg']=command(['dmesg'])['stdout']
(out/(stage+'.json')).write_text(json.dumps(data,indent=2))
print('REVIEW_STAGE_'+stage.upper()+'_PASS',flush=True)
`);
const machine='virt,gic-version=3'+(mode==='cxl'?',cxl=on':mode==='hmat'?',hmat=on':'');
const args=['-machine',machine,'-accel',process.env.BOOT_REVIEW_ACCEL??'tcg,thread=multi','-cpu',process.env.BOOT_REVIEW_CPU??'max','-smp','4','-m','4g,maxmem=8g,slots=4','-nographic','-nic','none','-bios','/opt/homebrew/share/qemu/edk2-aarch64-code.fd','-drive','if=none,id=os,format=qcow2,file='+overlay,'-device','virtio-blk-pci,drive=os','-virtfs','local,id=reviewout,path='+lab+',security_model=none,mount_tag=reviewout'];
if(mode==='cxl')args.push('-object','memory-backend-ram,id=vmem0,size=256M','-device','pxb-cxl,bus_nr=12,bus=pcie.0,id=cxl.1','-device','cxl-rp,port=0,bus=cxl.1,id=root_port13,chassis=0,slot=2','-device','cxl-type3,bus=root_port13,volatile-memdev=vmem0,id=cxl-vmem0','-M','cxl-fmw.0.targets.0=cxl.1,cxl-fmw.0.size=4G');
else{
 args.push('-object','memory-backend-ram,id=mem0,size=2G','-object','memory-backend-ram,id=mem1,size=2G','-numa','node,nodeid=0,cpus=0-3,memdev=mem0','-numa','node,nodeid=1,memdev=mem1'+(mode==='hmat'?',initiator=0':''),'-numa','dist,src=0,dst=1,val=40','-object','memory-backend-ram,id=hp0,size=1G');
 if(mode==='hmat')for(const [target,latency,bandwidth]of [[0,100,'20G'],[1,300,'5G']])args.push('-numa','hmat-lb,initiator=0,target='+target+',hierarchy=memory,data-type=access-latency,latency='+latency,'-numa','hmat-lb,initiator=0,target='+target+',hierarchy=memory,data-type=access-bandwidth,bandwidth='+bandwidth);
}
put('args.json',JSON.stringify(args,null,2));
let output='',login=false,sent=false,hotplug=false,after=false,expired=false,monitor=0;
const child=spawn('qemu-system-aarch64',args,{cwd:lab,stdio:['pipe','pipe','pipe']});
const timer=setTimeout(()=>{expired=true;child.kill('SIGTERM');},300000);
process.on('SIGINT',()=>{child.kill('SIGTERM');});
const collect=buffer=>{
 output+=buffer.toString();put('serial.log',output);
 if(/unhandled exception|failed to initialize|Could not open/.test(output)){child.kill('SIGTERM');return;}
 if(!login&&/login:/.test(output)){login=true;child.stdin.write('root\n');}
 if(login&&!sent&&/(?:root@[^\r\n]*[#$]|# )/.test(output)){sent=true;child.stdin.write('mkdir -p /mnt/boot-review; mount -t 9p -o trans=virtio,version=9p2000.L reviewout /mnt/boot-review; python3 /mnt/boot-review/guest.py '+mode+' before; echo REVIEW_COMMAND_RC=$?\n');}
 if(!hotplug&&/(?:^|[\r\n])REVIEW_STAGE_BEFORE_PASS/.test(output)){
  hotplug=true;if(mode==='cxl'){child.stdin.write('poweroff\n');}
  else child.stdin.write('\x01c');
 }
 if(hotplug&&mode!=='cxl'&&/\(qemu\)/.test(output)&&monitor===0){monitor=1;child.stdin.write('device_add pc-dimm,id=dimm0,memdev=hp0,node=1\ninfo memory-devices\n');setTimeout(()=>{child.stdin.write('\x01c');setTimeout(()=>child.stdin.write('sleep 5; python3 /mnt/boot-review/guest.py '+mode+' after; echo REVIEW_COMMAND_RC=$?\n'),300);},1000);}
 if(!after&&/(?:^|[\r\n])REVIEW_STAGE_AFTER_PASS/.test(output)){after=true;child.stdin.write('poweroff\n');}
};
child.stdout.on('data',collect);child.stderr.on('data',collect);
let status;try{status=await new Promise((ok,fail)=>{child.on('error',fail);child.on('close',ok);});}finally{clearTimeout(timer);}
assert.equal(expired,false,'guest timeout: '+output.slice(-2000));assert.equal(status,0,output.slice(-2000));
assert.match(output,/(?:^|[\r\n])REVIEW_STAGE_BEFORE_PASS/);
if(mode!=='cxl'){assert.match(output,/hotplugged: true/);assert.match(output,/(?:^|[\r\n])REVIEW_STAGE_AFTER_PASS/);}
assert.match(output,/Power down|reboot: Power down/);
console.log('PASS actual '+mode+' guest assertions and graceful poweroff; evidence '+lab);
