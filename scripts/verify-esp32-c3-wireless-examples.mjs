#!/usr/bin/env node
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdirSync,mkdtempSync,readFileSync,writeFileSync} from 'node:fs';
import {dirname,join} from 'node:path';
import {tmpdir} from 'node:os';
const source=process.env.ESP_IDF_ARTICLE_SOURCE||'/private/tmp/esp-idf-article-validation-2026-10-23';
const nimble=join(source,'components/bt/host/nimble/nimble');
const tmp=mkdtempSync(join(tmpdir(),'c3-wireless-'));
const base='src/content/blog/embedded/riscv/esp32-c3-mastering/';
const report={timestamp:new Date().toISOString(),checks:[],limits:['Pure native retry policy and pinned NimBLE API headers with upstream dummy NPL header plus explicit fake advertising/GATT/mbuf backend only. No Wi-Fi/BLE stack initialization, actual controller/host execution, RF/phone/AP/connection/security/pairing/provisioning/throughput/power tests. Dummy NPL is compile-time scaffolding, not a port/runtime test. CSFC size1 matches esp_nimble_cfg.h default; actual esp_err header included; transport implementations are explicit fail-if-called stubs; upstream headers marked system headers to suppress macOS queue macro redefinition warnings.']};
function run(cmd,args){const r=spawnSync(cmd,args,{encoding:'utf8',timeout:30000});if(r.error)throw r.error;assert.equal(r.status,0,r.stderr||r.stdout);return r.stdout;}
function fence(chapter,title){const doc=readFileSync(base+chapter,'utf8');const m=[...doc.matchAll(/^```\w+ title="([^"]+)"\n([\s\S]*?)^```\s*$/gm)].find(m=>m[1]===title);assert.ok(m,title);writeFileSync(join(tmp,title),m[2]);}
function stub(name,text){const p=join(tmp,name);mkdirSync(dirname(p),{recursive:true});writeFileSync(p,text);}
try{
 assert.equal(run('git',['-C',source,'rev-parse','HEAD']).trim(),'f5c3654a1c2d2a01f7f67def7a0dc48e691f63c0');
 assert.equal(run('git',['-C',nimble,'rev-parse','HEAD']).trim(),'0225775e49669cd4f070400908f73718bddce83b');
 fence('chapter07-wifi-stack.md','c3-wifi-retry.c');for(const t of ['c3-ble-phy.c','c3-notify-fits.c','c3-bonding.c','c3-battery.c'])fence('chapter08-ble-gap-gatt.md',t);
 stub('esp_log.h',String.raw`#pragma once
#include <stdio.h>
#define ESP_LOGI(t,...) (printf("I " __VA_ARGS__),puts(""))
#define ESP_LOGW ESP_LOGI
#define ESP_LOGE ESP_LOGI
`);
 stub('freertos/FreeRTOS.h',String.raw`#pragma once
#define pdMS_TO_TICKS(x) (x)
`);
 stub('freertos/task.h',String.raw`#pragma once
void vTaskDelay(unsigned);
`);
 stub('nvs_flash.h',String.raw`#pragma once
#include "esp_err.h"
int nvs_flash_init(void);
#undef ESP_ERROR_CHECK
#define ESP_ERROR_CHECK(x) assert((x)==0)
`);
 stub('nimble/nimble_port_freertos.h',String.raw`#pragma once
void nimble_port_freertos_init(void(*)(void*));void nimble_port_freertos_deinit(void);
`);
 stub('nimble/nimble_port.h',String.raw`#pragma once
int nimble_port_init(void);void nimble_port_run(void);
`);
 writeFileSync(join(tmp,'test.c'),String.raw`#include <assert.h>
#include <limits.h>
#include "c3-wifi-retry.c"
#include "esp_err.h"
#include "c3-ble-phy.c"
#include "c3-notify-fits.c"
#include "c3-bonding.c"
#include "c3-battery.c"
#define T(n) int n(void*p){(void)p;assert(0);return -1;}
T(ble_transport_to_ll_cmd_impl) T(ble_transport_to_hs_evt_impl)
int ble_transport_to_ll_acl_impl(struct os_mbuf*p){(void)p;assert(0);return -1;}
int ble_transport_to_ll_iso_impl(struct os_mbuf*p){(void)p;assert(0);return -1;}
int ble_transport_to_hs_acl_impl(struct os_mbuf*p){(void)p;assert(0);return -1;}
int ble_transport_to_hs_iso_impl(struct os_mbuf*p){(void)p;assert(0);return -1;}
struct ble_hs_cfg ble_hs_cfg;
static int advs, notes, notify_rc; static uint16_t last_conn;
int nvs_flash_init(void){return 0;} int nimble_port_init(void){return 0;} void nimble_port_run(void){} void nimble_port_freertos_deinit(void){}
void nimble_port_freertos_init(void(*f)(void*)){(void)f;} void vTaskDelay(unsigned x){(void)x;}
void ble_svc_gap_init(void){} void ble_svc_gatt_init(void){} int ble_svc_gap_device_name_set(const char*n){(void)n;return 0;}
int ble_gatts_count_cfg(const struct ble_gatt_svc_def*s){(void)s;return 0;} int ble_gatts_add_svcs(const struct ble_gatt_svc_def*s){(void)s;return 0;}
int ble_hs_util_ensure_addr(int p){(void)p;return 0;} int ble_hs_id_infer_auto(int p,uint8_t*o){(void)p;*o=0;return 0;}
int ble_gap_adv_set_fields(const struct ble_hs_adv_fields*f){assert(f->name_len==9);return 0;}
int ble_gap_adv_start(uint8_t o,const ble_addr_t*d,int32_t t,const struct ble_gap_adv_params*p,ble_gap_event_fn*c,void*x){(void)o;(void)d;(void)x;assert(t==BLE_HS_FOREVER&&c&&p->conn_mode==BLE_GAP_CONN_MODE_UND);advs++;return 0;}
int os_mbuf_append(struct os_mbuf*m,const void*p,uint16_t n){(void)m;(void)p;(void)n;return 0;}
static struct os_mbuf buf;
struct os_mbuf*ble_hs_mbuf_from_flat(const void*p,uint16_t n){(void)p;assert(n==1);return &buf;}
int ble_gatts_notify_custom(uint16_t c,uint16_t h,struct os_mbuf*p){assert(p&&h==42);notes++;last_conn=c;return notify_rc;}
static void ev(int type,int v,int conn){struct ble_gap_event e={.type=type};
 if(type==BLE_GAP_EVENT_CONNECT){e.connect.status=v;e.connect.conn_handle=conn;}
 if(type==BLE_GAP_EVENT_SUBSCRIBE){e.subscribe.attr_handle=42;e.subscribe.cur_notify=v;e.subscribe.conn_handle=conn;}
 if(type==BLE_GAP_EVENT_DISCONNECT)e.disconnect.reason=v;
 on_gap_event(&e,0);}
int ble_gap_set_prefered_le_phy(uint16_t c,uint8_t tx,uint8_t rx,uint16_t o){assert(c==7&&tx==BLE_GAP_LE_PHY_CODED_MASK&&rx==BLE_GAP_LE_PHY_CODED_MASK&&o==BLE_GAP_LE_PHY_CODED_S8);return BLE_HS_ENOTSUP;}
static uint16_t mtu; uint16_t ble_att_mtu(uint16_t c){(void)c;return mtu;}
static int stores; void ble_store_config_init(void){stores++;}
int ble_store_util_status_rr(struct ble_store_status_event*e,void*a){(void)e;(void)a;return 0;}
int main(void){uint32_t expected[]={1000,2000,4000,8000,16000,30000,30000};
 for(unsigned i=0;i<7;i++)assert(c3_wifi_retry_delay_ms(i+1)==expected[i]);
 assert(c3_wifi_retry_delay_ms(0)==1000&&c3_wifi_retry_delay_ms(UINT_MAX)==30000);
 assert(c3_wifi_should_retry(false,2)&&!c3_wifi_should_retry(false,3)&&c3_wifi_should_retry(true,UINT_MAX));
 assert(c3_request_coded_phy(7)==BLE_HS_ENOTSUP);
 mtu=0;assert(!c3_notify_fits(1,1));mtu=23;assert(c3_notify_fits(1,20)&&!c3_notify_fits(1,24));mtu=256;assert(c3_notify_fits(1,253)&&!c3_notify_fits(1,254));
 c3_enable_bonding();assert(stores==1&&ble_hs_cfg.sm_bonding&&ble_hs_cfg.sm_io_cap==BLE_SM_IO_CAP_NO_IO);
level_handle=42;on_sync();assert(advs==1);
 assert(battery_send(80)==0&&notes==0&&level==80);
 ev(BLE_GAP_EVENT_CONNECT,0x23e,0);assert(advs==2);
 ev(BLE_GAP_EVENT_CONNECT,0,1);assert(advs==2&&battery_send(79)==0&&notes==0);
 ev(BLE_GAP_EVENT_SUBSCRIBE,1,1);assert(battery_send(78)==0&&notes==1&&last_conn==1);
 ev(BLE_GAP_EVENT_SUBSCRIBE,0,1);assert(battery_send(77)==0&&notes==1);
 ev(BLE_GAP_EVENT_SUBSCRIBE,1,1);notify_rc=BLE_HS_ENOTCONN;assert(battery_send(76)==BLE_HS_ENOTCONN);notify_rc=0;
 ev(BLE_GAP_EVENT_DISCONNECT,0x208,1);assert(advs==3&&battery_send(75)==0&&notes==2);
 ev(BLE_GAP_EVENT_CONNECT,0,2);assert(battery_send(74)==0&&notes==2);
 ev(BLE_GAP_EVENT_SUBSCRIBE,1,2);assert(battery_send(73)==0&&notes==3&&last_conn==2);puts("ok");}
`);
 writeFileSync(join(tmp,'sdkconfig.h'),'');
 const inc=[tmp,join(source,'components/esp_common/include'),...['porting/nimble/include','porting/npl/dummy/include','nimble/include','nimble/host/include','nimble/transport/include','nimble/host/services/gap/include','nimble/host/services/gatt/include','nimble/host/util/include'].map(p=>join(nimble,p))].flatMap(p=>['-isystem',p]);
 run('clang',['-std=gnu11','-DMYNEWT_VAL_BLE_GATT_CSFC_SIZE=1','-Wall','-Wextra','-Werror','-Wno-unused-parameter','-fsanitize=address,undefined',...inc,join(tmp,'test.c'),'-o',join(tmp,'test')]);run(join(tmp,'test'),[]);
 report.checks.push({name:'retry policy and actual pinned NimBLE API fences with explicit fake backend',status:'PASS',cases:'Wi-Fi delay cap and stop rule; PHY args and rejection; notify length against MTU 0/23/256; bonding config; battery app: no notify before subscribe, after unsubscribe or after disconnect, new connection handle on resubscribe, advertising restarted after failed connect and disconnect, notify error returned, under ASan/UBSan'});report.result='PASS';
}catch(error){report.result='FAIL';report.error=error.stack;process.exitCode=1;}
writeFileSync('reports/adsense-audit/fixes/esp32-c3-wireless-2026-10-23.log',JSON.stringify(report,null,2)+'\n');console.log(JSON.stringify(report,null,2));
