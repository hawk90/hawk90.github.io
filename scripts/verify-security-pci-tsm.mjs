import assert from 'node:assert/strict';
import {readFileSync, writeFileSync, mkdirSync} from 'node:fs';
import {mkdir, writeFile, chmod} from 'node:fs/promises';
import {resolve, join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {createHash} from 'node:crypto';
const file = 'src/content/blog/embedded/embedded-security/chapter13-cxl-tee.md';
const article = readFileSync(file, 'utf8');
const work = resolve(process.env.PCI_TSM_WORK ?? `/private/tmp/security-pci-tsm-${Date.now()}`);
mkdirSync(work, {recursive: true});
const put = (name, data) => writeFileSync(join(work, name), JSON.stringify(data, null, 2) + '\n');
const hash = value => createHash('sha256').update(value).digest('hex');
const sources = {};
for (const [, name, source] of article.matchAll(/^```js title="([^"]+)"\n([\s\S]*?)^```/gm)) {
  sources[name] = source; writeFileSync(join(work, name), source);
}
assert.ok(sources['tsm-read.mjs'] && sources['tsm-view.mjs']);
const {readTsm} = await import(pathToFileURL(join(work, 'tsm-read.mjs')).href);
const {viewTsm} = await import(pathToFileURL(join(work, 'tsm-view.mjs')).href);
const common = {file, articleSha256: hash(article), node: process.version, work,
  sourceHashes: Object.fromEntries(Object.entries(sources).map(([n,s]) => [n,hash(s)])),
  limits: ['Filesystem collection/classification only; no TSM authentication/connection/bind operation',
    'No TDISP operational state, CXL TSP state, IDE traffic, cleanup or TVM workload execution',
    'Names read sequentially are not an atomic security snapshot']};
if (process.argv.includes('--capture')) {
  assert.equal(process.argv.length, 4, 'Usage: node scripts/verify-security-pci-tsm.mjs --capture DOMAIN:BUS:SLOT.FUNC');
  const snapshot = {sourceKind: 'host-readonly', ...await readTsm('/sys', process.argv[3])};
  put('capture.json', snapshot); put('report.json', {...common, status: 'CAPTURED', snapshot});
  console.log(JSON.stringify(snapshot, null, 2));
} else {
  assert.equal(process.argv.length, 2, 'Unknown argument');
  const bdf = '0000:5e:00.0', cases = [], skipped = [], snapshots = [];
  async function fixture(label, options, expected) {
    const root = join(work, 'fixtures', label);
    if (!options.noRoot) await mkdir(root, {recursive: true});
    const dev = join(root, 'bus/pci/devices', bdf);
    if (options.function) await mkdir(dev, {recursive: true});
    if (options.interface) await mkdir(join(dev, 'tsm'), {recursive: true});
    if (options.manager) await mkdir(join(root, 'class/tsm/tsm0'), {recursive: true});
    for (const name of ['connect', 'bound']) {
      if (options[name] !== undefined) await writeFile(join(dev, 'tsm', name), options[name]);
    }
    if (options.boundDirectory) await mkdir(join(dev, 'tsm/bound'));
    let blocked;
    if (options.blockBound) { blocked = join(dev, 'tsm/bound'); await chmod(blocked, 0); }
    let result;
    try { result = await readTsm(root, bdf); }
    finally { if (blocked) await chmod(blocked, 0o600); }
    assert.equal(result.interpretation.stage, expected, label);
    assert.equal(result.interpretation.tdispState, 'not_determined');
    assert.equal(result.interpretation.tspState, 'not_observed');
    assert.equal(result.interpretation.workload, 'not_observed');
    assert.equal(result.atomic, false);
    if (options.boundDirectory) assert.equal(result.observations.bound.kind, 'error');
    if (options.blockBound) assert.equal(result.observations.bound.code, 'EACCES');
    cases.push(label); snapshots.push({label, sourceKind: 'fixture', ...result});
    return result;
  }
  await fixture('no-sysfs', {noRoot:true}, 'sysfs_not_observed');
  await fixture('missing-function', {}, 'function_not_observed');
  await fixture('no-manager-no-interface', {function:true}, 'interface_not_observed');
  await fixture('manager-no-interface', {function:true,manager:true}, 'interface_not_observed');
  const ready = {function:true,interface:true,manager:true};
  await fixture('missing-bound', {...ready,connect:''}, 'partial_attributes');
  await fixture('empty-names', {...ready,connect:'\n',bound:'\n'}, 'empty_names');
  await fixture('connect-only', {...ready,connect:'tsm0\n',bound:'\n'}, 'connected_name_observed');
  const hidden = [];
  for (const label of ['LOCKED','RUN','ERROR']) {
    hidden.push((await fixture(`same-name-${label}`, {...ready,connect:'tsm0\n',bound:'tsm0\n'}, 'bound_name_observed')).interpretation);
  }
  assert.deepEqual(hidden[0], hidden[1]); assert.deepEqual(hidden[1], hidden[2]);
  await fixture('bound-with-empty-connect', {...ready,connect:'',bound:'tsm0'}, 'inconsistent_snapshot');
  await fixture('different-names', {...ready,connect:'tsm0',bound:'tsm1'}, 'inconsistent_snapshot');
  await fixture('directory-not-file', {...ready,connect:'tsm0',boundDirectory:true}, 'read_error');
  await fixture('malformed-text', {...ready,connect:'tsm0',bound:'tsm0\nRUN'}, 'read_error');
  if (process.getuid?.() !== 0) {
    await fixture('permission-denied', {...ready,connect:'tsm0',bound:'tsm0',blockBound:true}, 'read_error');
  } else skipped.push('permission-denied: root can bypass mode bits');
  const valid = snapshots.find(s => s.label === 'same-name-RUN').observations;
  for (const bad of ['../tsm0','0000:00:20.0','0000:00:00.8','0000:000:00.0','0000:00:00.0/tsm']) {
    await assert.rejects(readTsm(join(work,'fixtures/no-sysfs'), bad), /invalid PCI address/);
  }
  cases.push('reject-invalid-addresses');
  assert.throws(() => viewTsm({...valid, bound:{kind:'unknown'}}), /invalid observation/);
  assert.throws(() => viewTsm({...valid, bound:{kind:'name',value:'tsm0\nRUN'}}), /invalid TSM name/);
  cases.push('reject-invalid-observation-and-name');
  const permission = viewTsm({...valid,bound:{kind:'error',code:'EACCES'}});
  assert.equal(permission.stage,'read_error'); assert.equal(permission.tdispState,'not_determined');
  cases.push('error-metadata-not-empty');
  assert.deepEqual(viewTsm({...valid, claimedState:'RUN'}), viewTsm({...valid,claimedState:'ERROR'}));
  cases.push('external-state-label-not-evidence');
  put('report.json', {...common,status:'PASS',cases,caseGroups:cases.length,skipped,snapshots});
  console.log(`PASS PCI TSM: ${cases.length} filesystem/classification groups; hidden states indistinguishable\n${join(work,'report.json')}`);
}
