#!/usr/bin/env node
// Official GitLab schema + real AWS CLI against a local S3 protocol fixture.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = fileURLToPath(new URL('../', import.meta.url));
const work = resolve(process.env.BUILDROOT_SERVICE_REVIEW_WORK ?? '/private/tmp/buildroot-service-review');
mkdirSync(work, { recursive: true });
const article = 'src/content/blog/embedded/buildroot/chapter19-cicd.md';
const source = readFileSync(join(repo, article), 'utf8');
const before = spawnSync('git', ['show', `HEAD:${article}`], { cwd: repo, encoding: 'utf8' });
assert.equal(before.status, 0);
assert.equal(source.split('---')[1], before.stdout.split('---')[1]);
const put = (name, value) => writeFileSync(join(work, name), value);
const blocks = [...source.matchAll(/^```(yaml|bash)\n([\s\S]*?)^```/gm)];
const ci = blocks.find(m => m[1] === 'yaml' && m[2].startsWith('# .gitlab-ci.yml'))?.[2];
const upload = blocks.find(m => m[1] === 'bash' && m[2].startsWith('# 산출물 묶음'))?.[2];
assert.ok(ci && upload);
put('example.gitlab-ci.yml', ci);
put('upload.sh', upload);
put('source-sha256.txt', createHash('sha256').update(source).digest('hex') + '\n');
const schema = process.env.BUILDROOT_GITLAB_SCHEMA;
const python = process.env.BUILDROOT_REVIEW_PYTHON;
const aws = process.env.BUILDROOT_REVIEW_AWS;
assert.ok(schema && python && aws, 'Set BUILDROOT_GITLAB_SCHEMA, BUILDROOT_REVIEW_PYTHON and BUILDROOT_REVIEW_AWS');
put('gitlab-ci-schema.json', readFileSync(schema));
put('verify.py', String.raw`import hashlib, json, os, re, shlex, subprocess, sys, tempfile, threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlsplit, parse_qs, unquote
from xml.sax.saxutils import escape
import jsonschema, yaml

base = Path(__file__).resolve().parent
schema = json.loads((base / 'gitlab-ci-schema.json').read_text())
ci = yaml.safe_load((base / 'example.gitlab-ci.yml').read_text())
jsonschema.Draft7Validator(schema).validate(ci)
print('PASS GitLab official schema, including resolved YAML anchors', flush=True)
jobs = {k:v for k,v in ci.items() if isinstance(v, dict) and not k.startswith('.') and 'script' in v}
for name, job in jobs.items():
    assert job['stage'] in ci['stages'], name
    for need in job.get('needs', []):
        assert need in jobs, (name, need)
        assert ci['stages'].index(jobs[need]['stage']) < ci['stages'].index(job['stage'])
    assert job.get('artifacts', {}).get('paths') or name == 'deploy:artifacts', name
assert ci['deploy:artifacts']['only'] == ['main', r'/^release\//']
print('PASS job dependencies exist in earlier stages; deploy ref filter preserved', flush=True)

# This fixture accepts only the S3 operations exercised here. It is not AWS.
objects = {}
requests = []
lock = threading.Lock()
class S3(BaseHTTPRequestHandler):
    protocol_version = 'HTTP/1.1'
    def log_message(self, *args): pass
    def respond(self, status, body=b'', headers=None):
        self.send_response(status)
        self.send_header('Content-Length', str(len(body)))
        self.send_header('Connection', 'close')
        for k,v in (headers or {}).items(): self.send_header(k, v)
        self.end_headers()
        if body: self.wfile.write(body)
    def do_GET(self):
        u = urlsplit(self.path)
        bucket, _, key = unquote(u.path).lstrip('/').partition('/')
        query = parse_qs(u.query)
        with lock:
            requests.append(['GET', bucket, key, query])
            if 'list-type' in query:
                prefix = query.get('prefix', [''])[0]
                rows = [(k,v) for (b,k),v in objects.items() if b == bucket and k.startswith(prefix)]
                content = ''.join('<Contents><Key>'+escape(k)+'</Key><LastModified>2030-01-01T00:00:00.000Z</LastModified><ETag>&quot;'+hashlib.md5(v).hexdigest()+'&quot;</ETag><Size>'+str(len(v))+'</Size><StorageClass>STANDARD</StorageClass></Contents>' for k,v in rows)
                xml = '<?xml version="1.0"?><ListBucketResult xmlns="http://s3.amazonaws.com/doc/2006-03-01/"><Name>'+escape(bucket)+'</Name><Prefix>'+escape(prefix)+'</Prefix><KeyCount>'+str(len(rows))+'</KeyCount><MaxKeys>1000</MaxKeys><IsTruncated>false</IsTruncated>'+content+'</ListBucketResult>'
                return self.respond(200, xml.encode(), {'Content-Type':'application/xml'})
            if (bucket,key) in objects: return self.respond(200, objects[bucket,key])
        self.respond(404)
    def do_PUT(self):
        bucket, _, key = unquote(urlsplit(self.path).path).lstrip('/').partition('/')
        assert not self.headers.get('Transfer-Encoding'), 'unexpected chunked fixture request'
        body = self.rfile.read(int(self.headers['Content-Length']))
        with lock:
            requests.append(['PUT',bucket,key,len(body)])
            objects[bucket,key] = body
        self.respond(200, headers={'ETag':'"'+hashlib.md5(body).hexdigest()+'"'})

server = ThreadingHTTPServer(('127.0.0.1', 0), S3)
thread = threading.Thread(target=server.serve_forever, daemon=True)
thread.start()
endpoint = 'http://127.0.0.1:'+str(server.server_port)
aws = str(Path(sys.argv[1]).resolve())
env = {k:v for k,v in os.environ.items() if not k.startswith('AWS_')}
env.update(AWS_CONFIG_FILE=str(base/'no-config'), AWS_SHARED_CREDENTIALS_FILE=str(base/'no-credentials'), AWS_EC2_METADATA_DISABLED='true', AWS_DEFAULT_REGION='us-east-1', AWS_REQUEST_CHECKSUM_CALCULATION='when_required', AWS_MAX_ATTEMPTS='1')
run = Path(tempfile.mkdtemp(prefix='run.', dir=base))
def command(args, cwd=run, expected=0):
    result = subprocess.run(args, cwd=cwd, env=env, text=True, capture_output=True, timeout=30)
    with (base/'commands.log').open('a') as log:
        log.write(shlex.join(args)+'\n'+result.stdout+result.stderr+'\n')
    assert result.returncode == expected, (args, result.returncode, result.stderr)
    return result
def s3(*args, expected=0):
    return command([aws, '--endpoint-url', endpoint, '--no-sign-request', 's3', *args, '--no-progress'], expected=expected)
print(command([aws, '--version']).stdout.strip(), flush=True)
bin_dir = run/'bin'
bin_dir.mkdir()
(bin_dir/'aws').write_text('#!/bin/sh\nexec '+shlex.quote(aws)+' --endpoint-url '+shlex.quote(endpoint)+' --no-sign-request "$@"\n')
(bin_dir/'aws').chmod(0o755)
env['PATH'] = str(bin_dir)+os.pathsep+env['PATH']

try:
    # Run the exact deploy commands extracted from the article's GitLab YAML.
    for board in ['imx8mp_evk','raspberrypi4_64']:
        p = run/'artifacts'/board/'images'/'rootfs.ext4'
        p.parent.mkdir(parents=True)
        p.write_bytes(board.encode())
    (run/'sdk.tar.gz').write_bytes(b'fixture SDK tarball')
    env['CI_COMMIT_SHA'] = 'test-commit'
    deploy = '\n'.join(ci['deploy:artifacts']['script'])
    command(['bash','-e','-c',deploy])
    for board in ['imx8mp_evk','raspberrypi4_64']:
        assert objects['artifacts.example.com','test-commit/'+board+'/images/rootfs.ext4'] == board.encode()
    assert objects['artifacts.example.com','test-commit/sdk/sdk.tar.gz'] == b'fixture SDK tarball'
    print('PASS real AWS CLI: GitLab deploy sync/cp preserve board keys and bytes', flush=True)

    # Same tag, two SDKs: reproduce old overwrite, then run corrected example.
    command(['git','init','-q'])
    command(['git','-c','user.name=Fixture','-c','user.email=fixture@example.invalid','commit','--allow-empty','-qm','fixture'])
    tag = command(['git','describe','--tags','--always']).stdout.strip()
    for name in ['output/images/sdcard.img','output/update.raucb','sbom.json']:
        p = run/name
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_bytes(b'fixture '+name.encode())
    for board in ['imx8mp_evk','raspberrypi4_64']:
        sdk = run/(board+'-sdk.tar.gz')
        sdk.write_bytes(board.encode())
        s3('cp', str(sdk), 's3://artifacts.example.com/sdk/'+tag+'-sdk.tar.gz')
    assert objects['artifacts.example.com','sdk/'+tag+'-sdk.tar.gz'] == b'raspberrypi4_64'
    print('PASS reproduced original same-tag SDK overwrite', flush=True)
    for board in ['imx8mp_evk','raspberrypi4_64']:
        env.update(BOARD=board, SDK_TARBALL=str(run/(board+'-sdk.tar.gz')))
        command(['bash',str(base/'upload.sh')])
    for board in ['imx8mp_evk','raspberrypi4_64']:
        assert objects['artifacts.example.com','sdk/'+board+'/'+tag+'-sdk.tar.gz'] == board.encode()
    print('PASS article upload script: two board SDKs survive with exact bytes', flush=True)

    before_puts = len([r for r in requests if r[0]=='PUT'])
    s3('cp', str(run/'sdk.tar.gz'), 's3://artifacts.example.com/dryrun/sdk.tar.gz','--dryrun')
    assert len([r for r in requests if r[0]=='PUT']) == before_puts
    print('PASS AWS CLI dryrun sends no PUT', flush=True)
    missing = command([aws, '--endpoint-url',endpoint,'--no-sign-request','s3','cp','missing-file','s3://artifacts.example.com/missing'], expected=255)
    assert len([r for r in requests if r[0]=='PUT']) == before_puts
    env['SDK_TARBALL'] = str(run/'missing-file')
    failed = subprocess.run(['bash',str(base/'upload.sh')],cwd=run,env=env,capture_output=True,text=True,timeout=30)
    assert failed.returncode != 0
    # SD image precedes SDK; later SBOM/OTA uploads must not run after failure.
    new_puts = [r for r in requests if r[0]=='PUT'][before_puts:]
    assert len(new_puts) == 1 and new_puts[0][2].endswith('/sdcard.img'), new_puts
    print('PASS missing SDK fails and prevents later SBOM/OTA uploads', flush=True)
finally:
    (base/'requests.json').write_text(json.dumps(requests,indent=2))
    (base/'object-sha256.json').write_text(json.dumps({b+'/'+k:hashlib.sha256(v).hexdigest() for (b,k),v in objects.items()},indent=2))
    server.shutdown()
    server.server_close()
`);
const r = spawnSync(python, [join(work, 'verify.py'), aws], { encoding: 'utf8', maxBuffer: 2_000_000, timeout: 120_000 });
put('results.log', (r.stdout ?? '') + (r.stderr ?? ''));
process.stdout.write(readFileSync(join(work, 'results.log')));
assert.equal(r.status, 0, r.error?.message ?? 'service contract verification failed');
