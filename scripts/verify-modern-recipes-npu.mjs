// Compile the pinned model locally; never interpret compiler estimates as inference.
import assert from 'node:assert/strict';
import {readFileSync, writeFileSync, mkdirSync, readdirSync, existsSync} from 'node:fs';
import {resolve, join} from 'node:path';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';

const articleFile = 'src/content/blog/embedded/modern-recipes/part12-03-npu-architecture.md';
const article = readFileSync(articleFile, 'utf8');
const work = resolve(process.env.NPU_REVIEW_WORK ?? `/private/tmp/modern-npu-${Date.now()}`);
const model = resolve(process.env.NPU_MODEL ?? '/tmp/person_detect.tflite');
const vela = process.env.VELA ?? 'vela';
const python = process.env.NPU_PYTHON ?? 'python3';
const sha = value => createHash('sha256').update(value).digest('hex');
const put = (name, value) => writeFileSync(join(work, name), value);
mkdirSync(work, {recursive: true});
const sourceHashes = {};
for (const [, name, source] of article.matchAll(/^```\w+ title="([^"]+)"\n([\s\S]*?)^```/gm)) {
  assert.ok(['cycle-check.py', 'sensitivity.ini'].includes(name));
  put(name, source); sourceHashes[name] = sha(source);
}
assert.equal(Object.keys(sourceHashes).length, 2);
assert.equal(sha(readFileSync(model)), '808cfdfc0cf3a6fa6f6fa26bfa379ea97c16d5db7334637766e39c3408502e9d');
const commands = [];
function run(args, expectedSuccess = true) {
  const result = spawnSync(args[0], args.slice(1), {cwd: work, encoding: 'utf8', timeout: 120000, maxBuffer: 8 * 2 ** 20});
  const output = (result.stdout ?? '') + (result.stderr ?? '');
  commands.push({args, status: result.status, signal: result.signal, output});
  put('commands.json', JSON.stringify(commands, null, 2) + '\n');
  assert.ifError(result.error);
  if (result.status === null) assert.ok(result.signal, 'Termination must have a recorded signal');
  assert.equal(result.status === 0, expectedSuccess, `${args.join(' ')}\n${output}`);
  return output;
}
assert.match(run([vela, '--version']), /5\.2\.0/);
const environment = JSON.parse(run([python, '-c', `import json,sys,platform,numpy,flatbuffers
from importlib.metadata import version
from pathlib import Path
import ethosu.vela.architecture_features as a
from ethosu.vela.tflite.Model import Model
from ethosu.vela.tflite.TensorType import TensorType
m=Model.GetRootAsModel(Path(sys.argv[1]).read_bytes(),0)
s=m.Subgraphs(0); t=s.Tensors(s.Inputs(0))
assert list(t.ShapeAsNumpy()) == [1,96,96,1] and t.Type() == TensorType.INT8
print(json.dumps(dict(python=sys.version.split()[0],platform=platform.platform(),
 vela=version('ethos-u-vela'),numpy=numpy.__version__,flatbuffers=flatbuffers.__version__,
 velaIni=str(Path(a.__file__).parents[1]/'config_files/Arm/vela.ini'),
 inputShape=[int(x) for x in t.ShapeAsNumpy()],inputType='INT8')))`, model]));
assert.equal(environment.vela, '5.2.0');
const baseIni = readFileSync(environment.velaIni);
put('Arm-vela.ini', baseIni);
put('report-case.py', `import csv,json,runpy,sys
from pathlib import Path
folder=Path(sys.argv[1])
result=runpy.run_path('cycle-check.py')['check'](folder)
with next(folder.glob('*_summary_*.csv')).open(newline='') as f:
 summary=next(csv.DictReader(f))
print(json.dumps(dict(check=result,summary=summary)))
`);
const cases = [
  {name: 'u64', mac: 64, system: 'Ethos_U55_High_End_Embedded'},
  {name: 'u128', mac: 128, system: 'Ethos_U55_High_End_Embedded'},
  {name: 'u256', mac: 256, system: 'Ethos_U55_High_End_Embedded'},
  {name: 'slow128', mac: 128, system: 'Ethos_U55_LabSlow'},
  {name: 'fast128', mac: 128, system: 'Ethos_U55_LabFast'},
];
const results = [];
for (const item of cases) {
  const out = join(work, item.name);
  assert.ok(!existsSync(out), `Use a fresh work directory: ${out}`);
  const args = [vela, model, '--config', 'Arm/vela.ini'];
  if (item.system.includes('_Lab')) args.push('--config', join(work, 'sensitivity.ini'));
  args.push('--accelerator-config', `ethos-u55-${item.mac}`, '--system-config', item.system,
    '--memory-mode', 'Shared_Sram', '--optimise', 'Performance',
    '--verbose-cycle-estimate', '--verbose-performance', '--output-dir', out);
  const log = run(args);
  put(item.name + '.log', log);
  const data = JSON.parse(run([python, join(work, 'report-case.py'), out]));
  assert.equal(data.summary.system_config, item.system);
  assert.equal(data.summary.accelerator_configuration, `Ethos_U55_${item.mac}`);
  assert.equal(data.summary.memory_mode, 'Shared_Sram');
  assert.equal(Number(data.summary.core_clock), 500000000);
  assert.equal(Number(data.summary.nn_macs), 7160196);
  assert.equal(Number(data.summary.cycles_total) / 500000000, Number(data.summary.inference_time));
  assert.match(log, /CPU operators = 0 /);
  assert.match(log, /NPU operators = 57 /);
  assert.ok(readdirSync(out).some(x => x.endsWith('_vela.tflite')));
  results.push({...item, ...data, cpuOperators: 0, npuOperators: 57});
}
// Failure checks use real Vela, then damaged copies of a successful report.
put('renamed.ini', readFileSync(join(work, 'sensitivity.ini'), 'utf8').replaceAll('Ethos_U55_LabSlow', 'LabSlow'));
const renamedOut = join(work, 'renamed');
run([vela, model, '--config', 'Arm/vela.ini', '--config', join(work, 'renamed.ini'),
  '--accelerator-config', 'ethos-u55-128', '--system-config', 'LabSlow',
  '--memory-mode', 'Shared_Sram', '--optimise', 'Performance', '--verbose-cycle-estimate',
  '--verbose-performance', '--output-dir', renamedOut]);
const renameDiagnostic = JSON.parse(run([python, join(work, 'report-case.py'), renamedOut]));
assert.equal(Number(renameDiagnostic.summary.cycles_total), 350041);
assert.notEqual(renameDiagnostic.summary.cycles_total, results[3].summary.cycles_total);
put('truncated.tflite', readFileSync(model).subarray(0, 8));
const commonFailureArgs = ['--config', 'Arm/vela.ini', '--accelerator-config', 'ethos-u55-128', '--memory-mode', 'Shared_Sram'];
assert.match(run([vela, model, ...commonFailureArgs, '--system-config', 'DoesNotExist', '--output-dir', join(work, 'bad-config')], false), /DoesNotExist/);
run([vela, join(work, 'truncated.tflite'), ...commonFailureArgs, '--system-config', 'Ethos_U55_High_End_Embedded', '--output-dir', join(work, 'bad-model')], false);
put('bad-csv.py', `import csv,json,runpy,shutil
from pathlib import Path
check=runpy.run_path('cycle-check.py')['check']
base=Path('u128'); outcomes=[]
def rows(path):
 with path.open(newline='') as f:
  reader=csv.DictReader(f); return reader.fieldnames,list(reader)
def write(path,fields,data):
 with path.open('w',newline='') as f:
  writer=csv.DictWriter(f,fieldnames=fields);writer.writeheader();writer.writerows(data)
for case in ['missing-column','negative','nan','wrong-max','wrong-summary','empty-rows','extra-summary','missing-summary']:
 folder=Path('csv-'+case);shutil.copytree(base,folder)
 per=folder/'person_detect_per-layer.csv'; fields,data=rows(per)
 summary=next(folder.glob('*_summary_*.csv'))
 if case=='missing-column':
  fields.remove('NPU')
  for row in data: del row['NPU']
 elif case=='negative': data[0]['NPU']='-1'
 elif case=='nan': data[0]['NPU']='NaN'
 elif case=='wrong-max': data[0]['Op Cycles']=str(int(data[0]['Op Cycles'])+1)
 elif case=='empty-rows': data=[]
 elif case=='wrong-summary':
  h,s=rows(summary);s[0]['cycles_total']=str(int(s[0]['cycles_total'])+1);write(summary,h,s)
 elif case=='extra-summary': shutil.copyfile(summary,folder/'another_summary_test.csv')
 elif case=='missing-summary': summary.unlink()
 write(per,fields,data)
 try: check(folder)
 except (ValueError,KeyError,FileNotFoundError): outcomes.append(case)
 else: raise AssertionError('accepted '+case)
print(json.dumps(outcomes))
`);
const csvRejections = JSON.parse(run([python, join(work, 'bad-csv.py')]));
const expected = [[369563,237680,457984],[204284,245728,353931],[127348,233280,299767],
  [205480,497504,572766],[204141,120840,254042]];
for (const [i, item] of results.entries()) {
  const vector = ['cycles_npu','cycles_off_chip_flash_access','cycles_total'].map(k => Number(item.summary[k]));
  assert.deepEqual(vector, expected[i], `Article table differs for ${item.name}`);
}
const report = {status:'PASS', articleFile, articleSha256:sha(article), sourceHashes,
  modelSha256:sha(readFileSync(model)), baseIniSha256:sha(baseIni), environment, results,
  compilerFailureCases:2, compilerFailures:commands.filter(x => x.status !== 0).map(({args,status,signal}) => ({args,status,signal})),
  csvRejections, renameDiagnostic,
  scope:'Actual Vela compilation and report checks; no model inference, accuracy, hardware timing or power measurement'};
put('report.json', JSON.stringify(report, null, 2) + '\n');
console.log(`PASS: 5 controlled compilations + rename diagnostic, per-layer/summary checks, 2 compiler failures, ${csvRejections.length} CSV rejections. ${work}/report.json`);
