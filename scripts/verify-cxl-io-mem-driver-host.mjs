#!/usr/bin/env node
// Run pinned HDM functions with explicit config/MMIO mocks and the article's map.
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync,mkdirSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
const root=process.env.CXL_LINUX_SOURCE??'/Users/hawk/Workspaces/code-review-sources/linux-v6.12';
const lab=process.env.CXL_HOST_WORK??'/private/tmp/cxl-review-20261201/ch06-08-11';mkdirSync(lab,{recursive:true});
const header=readFileSync(join(root,'drivers/cxl/cxl.h'),'utf8');const hdm=readFileSync(join(root,'drivers/cxl/core/hdm.c'),'utf8');
function fn(s,sig){const start=s.indexOf(sig);assert(start>=0,sig);let end=s.indexOf('{',start)+1,d=1;for(;d;end++){if(s[end]==='{')d++;if(s[end]==='}')d--;assert(end<s.length);}return s.slice(start,end);}
const defs=header.split('\n').filter(x=>/^#define\s+(CXL_HDM_DECODER|CXL_DECODER_MIN_GRANULARITY|CXL_DECODER_MAX_ENCODED_IG|CXL_DECODER_F_ENABLE)/.test(x)).join('\n');
const enc=['eig_to_granularity','eiw_to_ways','granularity_to_eig','ways_to_eiw'].map(n=>fn(header,'static inline int '+n+'(')).join('\n');
const helpers=['cxld_set_interleave','cxld_set_type','cxlsd_set_targets'].map(n=>fn(hdm,'static void '+n+'(')).join('\n');
const awaiter=fn(hdm,'static int cxld_await_commit(');const commit=fn(hdm,'static int cxl_decoder_commit(');
const c=String.raw`#include <stdint.h>
#include <assert.h>
#include <stdbool.h>
#include <errno.h>
#include <stdio.h>
#include <string.h>
typedef uint8_t u8;typedef uint16_t u16;typedef uint32_t u32;typedef uint64_t u64;
#define __iomem
#define BIT(n) (1U<<(n))
#define GENMASK(h,l) ((uint32_t)((~0ULL<<(l))&(~0ULL>>(63-(h)))))
#define GENMASK_ULL(h,l) ((~0ULL<<(l))&(~0ULL>>(63-(h))))
#define FIELD_GET(m,v) (((v)&(m))>>__builtin_ctzll(m))
#define FIELD_PREP(m,v) (((uint64_t)(v)<<__builtin_ctzll(m))&(m))
#define SZ_16K 16384
#define WARN_ONCE(c,...) (!!(c))
#define dev_dbg(...) ((void)0)
#define CXL_DECODER_HOSTONLYMEM 3
#define COMMIT_TIMEOUT_MS 20
static bool is_power_of_2(unsigned x){return x&&!(x&(x-1));}
static int ilog2(unsigned x){return 31-__builtin_clz(x);}
static void u32p_replace_bits(u32 *p,u32 val,u32 mask){*p=(*p&~mask)|(u32)FIELD_PREP(mask,val);}
`+defs+'\n'+enc+String.raw`
struct device{struct device *parent;void *data;int kind;};
struct cxl_port{struct device dev;int id,commit_end;};
struct cxl_hdm{struct{void *hdm_decoder;}regs;};
struct range{u64 start,end;};
struct cxl_decoder{struct device dev;int id,flags,interleave_ways,interleave_granularity,target_type;struct range hpa_range;void(*reset)(struct cxl_decoder*);};
struct cxl_dport{unsigned port_id;};
struct cxl_switch_decoder{struct cxl_decoder cxld;struct cxl_dport *target[8];};
struct cxl_memdev_state{struct{bool sanitize_active;}security;};
struct cxl_dev_state{struct cxl_memdev_state *mds;};
struct cxl_memdev{struct device dev;struct cxl_dev_state *cxlds;};
struct cxl_endpoint_decoder{struct cxl_decoder cxld;u64 skip;struct cxl_memdev *memdev;};
static struct cxl_port *to_cxl_port(struct device *p){return (void*)p;}
static void *dev_get_drvdata(struct device *p){return p->data;}
static int cxl_num_decoders_committed(struct cxl_port *p){return p->commit_end+1;}
static bool is_endpoint_decoder(struct device *p){return p->kind==1;}
static bool is_switch_decoder(struct device *p){return p->kind==2;}
static struct cxl_endpoint_decoder *to_cxl_endpoint_decoder(struct device *p){return (void*)p;}
static struct cxl_switch_decoder *to_cxl_switch_decoder(struct device *p){return (void*)p;}
static struct cxl_memdev *cxled_to_memdev(struct cxl_endpoint_decoder *p){return p->memdev;}
static struct cxl_memdev_state *to_cxl_memdev_state(struct cxl_dev_state *p){return p->mds;}
static int cxl_dpa_rwsem,locks;
static void down_read(int *p){(void)p;locks++;}static void up_read(int *p){(void)p;locks--;}
static u64 range_len(struct range *p){return p->end-p->start+1;}
static u32 upper_32_bits(u64 x){return x>>32;}static u32 lower_32_bits(u64 x){return x;}
static u32 regs[256];static int mode,reads,writes,sleeps,resets;static bool armed;
static u32 readl(void *p){u32 v=*(u32*)p;if(armed&&p==(void*)((char*)regs+CXL_HDM_DECODER0_CTRL_OFFSET(0))){reads++;if(mode==0||(mode==1&&reads==3))v|=CXL_HDM_DECODER0_CTRL_COMMITTED;if(mode==2)v|=CXL_HDM_DECODER0_CTRL_COMMIT_ERROR|CXL_HDM_DECODER0_CTRL_COMMITTED;}return v;}
static void writel(u32 v,void *p){*(u32*)p=v;writes++;if(p==(void*)((char*)regs+CXL_HDM_DECODER0_CTRL_OFFSET(0))&&(v&CXL_HDM_DECODER0_CTRL_COMMIT))armed=true;}
static void fsleep(int us){assert(us==1000);sleeps++;}
static void reset_backend(struct cxl_decoder *p){resets++;to_cxl_port(p->dev.parent)->commit_end--;regs[CXL_HDM_DECODER0_CTRL_OFFSET(0)/4]&=~CXL_HDM_DECODER0_CTRL_COMMIT;}
`+helpers+'\n'+awaiter+'\n'+commit+String.raw`
static void clear_backend(void){memset(regs,0,sizeof regs);reads=writes=sleeps=resets=locks=0;armed=false;}
int main(void){
 unsigned g,w;u16 eg;u8 ew;unsigned encoding_cases=0;
 for(unsigned i=0;i<7;i++){assert(!eig_to_granularity(i,&g)&&g==(256U<<i));assert(!granularity_to_eig(g,&eg)&&eg==i);encoding_cases++;}
 assert(eig_to_granularity(7,&g)==-EINVAL);for(int x=-1;x<=20000;x++){int r=granularity_to_eig(x,&eg);assert((r==0)==(x>=256&&x<=16384&&is_power_of_2(x)));encoding_cases++;}
 const unsigned ways[]={1,2,4,8,16,3,6,12};const unsigned eiw[]={0,1,2,3,4,8,9,10};
 for(unsigned i=0;i<8;i++){assert(!ways_to_eiw(ways[i],&ew)&&ew==eiw[i]);assert(!eiw_to_ways(ew,&w)&&w==ways[i]);encoding_cases++;}
 for(unsigned x=0;x<32;x++){bool valid=false;for(unsigned i=0;i<8;i++)valid|=x==eiw[i];assert((eiw_to_ways(x,&w)==0)==valid);encoding_cases++;}
 for(unsigned x=0;x<=20;x++){bool valid=false;for(unsigned i=0;i<8;i++)valid|=x==ways[i];assert((ways_to_eiw(x,&ew)==0)==valid);encoding_cases++;}
 printf("PASS %u original interleave encoding boundary/roundtrip cases\n",encoding_cases);
 struct cxl_hdm h={.regs={regs}};struct cxl_port port={.dev={.data=&h},.commit_end=-1};struct cxl_memdev_state state={0};struct cxl_dev_state ds={&state};struct cxl_memdev mem={.cxlds=&ds};
 struct cxl_endpoint_decoder ep={.cxld={.dev={.parent=&port.dev,.kind=1},.id=0,.interleave_ways=1,.interleave_granularity=256,.target_type=3,.hpa_range={0x10000000000ULL,0x1000fffffffULL},.reset=reset_backend},.skip=0x20000000,.memdev=&mem};
 clear_backend();ep.cxld.flags=CXL_DECODER_F_ENABLE;assert(!cxl_decoder_commit(&ep.cxld)&&!writes&&!reads);ep.cxld.flags=0;
 clear_backend();ep.cxld.id=1;assert(cxl_decoder_commit(&ep.cxld)==-EBUSY&&!writes);ep.cxld.id=0;
 clear_backend();state.security.sanitize_active=true;assert(cxl_decoder_commit(&ep.cxld)==-EBUSY&&!writes);state.security.sanitize_active=false;
 for(mode=0;mode<4;mode++){
  clear_backend();port.commit_end=-1;ep.cxld.flags=0;int r=cxl_decoder_commit(&ep.cxld);
  assert(!locks);assert(regs[CXL_HDM_DECODER0_BASE_HIGH_OFFSET(0)/4]==0x100);assert(regs[CXL_HDM_DECODER0_BASE_LOW_OFFSET(0)/4]==0);assert(regs[CXL_HDM_DECODER0_SIZE_LOW_OFFSET(0)/4]==0x10000000);assert(regs[CXL_HDM_DECODER0_SKIP_LOW(0)/4]==0x20000000);
  if(mode<2){assert(!r&&(ep.cxld.flags&CXL_DECODER_F_ENABLE)&&port.commit_end==0&&!resets);assert(reads==(mode==0?1:3)&&sleeps==(mode==0?0:2));}
  if(mode==2){assert(r==-EIO&&resets==1&&!(ep.cxld.flags&CXL_DECODER_F_ENABLE));assert(!(regs[CXL_HDM_DECODER0_CTRL_OFFSET(0)/4]&CXL_HDM_DECODER0_CTRL_COMMIT));}
  if(mode==3){assert(r==-ETIMEDOUT&&resets==1&&reads==20&&sleeps==20&&!(ep.cxld.flags&CXL_DECODER_F_ENABLE));}
 }
 clear_backend();port.commit_end=-1;mode=0;struct cxl_dport a={7},b={9};struct cxl_switch_decoder sw={.cxld=ep.cxld,.target={&a,&b}};sw.cxld.flags=0;sw.cxld.dev.kind=2;sw.cxld.interleave_ways=2;assert(!cxl_decoder_commit(&sw.cxld));assert(regs[CXL_HDM_DECODER0_TL_LOW(0)/4]==0x907&&regs[CXL_HDM_DECODER0_TL_HIGH(0)/4]==0);
 puts("PASS eight original decoder commit cases: enabled/order/sanitize gates, immediate/delayed/error/timeout, switch target write; reset/MMIO backends are mocks");
}
`;
writeFileSync(join(lab,'hdm-host.c'),c);const b=spawnSync('clang',['-std=gnu11','-Wall','-Wextra','-Werror','-fsanitize=address,undefined',join(lab,'hdm-host.c'),'-o',join(lab,'hdm-host')],{encoding:'utf8'});assert.equal(b.status,0,b.stderr);const run=spawnSync(join(lab,'hdm-host'),[],{encoding:'utf8'});assert.equal(run.status,0,run.stderr);writeFileSync(join(lab,'hdm-host.log'),run.stdout);process.stdout.write(run.stdout);
const article=readFileSync('src/content/blog/embedded/hardware/cxl/chapter08-cxl-mem.md','utf8');const match=article.match(/^```js title="cxl-two-way-address.mjs"\n([\s\S]*?)^```/m);assert(match);const file=join(lab,'teaching-map.mjs');writeFileSync(file,match[1]);const {translateTwoWay}=await import(pathToFileURL(file));
const base=0x80000000n,size=0x80000000n,g=256n;assert.deepEqual(translateTwoWay(base+256n,base,size,g),{target:1,dpa:0n});assert.deepEqual(translateTwoWay(base+size-1n,base,size,g),{target:1,dpa:0x3fffffffn});
for(let i=0n;i<65536n;i++){const r=translateTwoWay(base+i,base,size,g);assert.equal((r.dpa/g*2n+BigInt(r.target))*g+r.dpa%g,i);}
const high=(1n<<63n)+17n;assert.deepEqual(translateTwoWay(high+512n,high,1024n,g),{target:0,dpa:256n});
for(const args of [[base-1n,base,size,g],[base+size,base,size,g],[base,base,0n,g],[base,base,size,128n],[base,base,size,768n],[base,base,size,32768n],[base,base,513n,g],[0n,(1n<<64n)-1n,512n,g],[1,0n,512n,g],[-1n,0n,512n,g]])assert.throws(()=>translateTwoWay(...args));
const log='PASS actual article BigInt map: 65536 inverse roundtrips, boundaries/large address and ten invalid inputs; mathematical model only\n';writeFileSync(join(lab,'teaching-map.log'),log);process.stdout.write(log);

const cdat=readFileSync(join(root,'drivers/cxl/core/cdat.c'),'utf8');
const acpi=readFileSync(join(root,'include/acpi/actbl1.h'),'utf8').split('\n').filter(x=>/^#define ACPI_HMAT_(ACCESS|READ|WRITE)_(LATENCY|BANDWIDTH)/.test(x)).join('\n');
const normalize=fn(cdat,'static u32 cdat_normalize(');
const nc=String.raw`#include <stdint.h>
#include <limits.h>
#include <assert.h>
#include <stdio.h>
typedef uint8_t u8;typedef uint16_t u16;typedef uint32_t u32;typedef uint64_t u64;
#define DIV_ROUND_UP(n,d) (((n)+(d)-1)/(d))
`+acpi+'\n'+normalize+String.raw`
int main(void){assert(cdat_normalize(15,10000,ACPI_HMAT_READ_LATENCY)==150);assert(cdat_normalize(25,10000,ACPI_HMAT_WRITE_LATENCY)==250);assert(cdat_normalize(16,1000,ACPI_HMAT_READ_BANDWIDTH)==16000);assert(cdat_normalize(16,1000,ACPI_HMAT_WRITE_BANDWIDTH)==16000);assert(cdat_normalize(1,1001,ACPI_HMAT_READ_LATENCY)==2);assert(!cdat_normalize(0,1000,0));assert(!cdat_normalize(65535,1000,0));assert(!cdat_normalize(2,(uint64_t)UINT_MAX,0));puts("PASS eight original CDAT normalize cases: latency/bandwidth units, rounding, invalid entries and overflow");}
`;
writeFileSync(join(lab,'cdat-host.c'),nc);const nb=spawnSync('clang',['-std=c11','-Wall','-Wextra','-Werror','-fsanitize=address,undefined',join(lab,'cdat-host.c'),'-o',join(lab,'cdat-host')],{encoding:'utf8'});assert.equal(nb.status,0,nb.stderr);const nr=spawnSync(join(lab,'cdat-host'),[],{encoding:'utf8'});assert.equal(nr.status,0,nr.stderr);writeFileSync(join(lab,'cdat-host.log'),nr.stdout);process.stdout.write(nr.stdout);
