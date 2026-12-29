#!/usr/bin/env node
// Embedded Security Ch 5: builds the printed host harness around the unchanged storage sources of
// OP-TEE OS 4.5.0, compares its output with the post, and checks the printed TA helper with mocks.
// OPTEE_ARTICLE_SOURCE: optee_os at 4.5.0. OPENSSL: prefix of OpenSSL 3 or later.
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const post = process.argv[2] ?? 'src/content/blog/embedded/embedded-security/chapter05-tee.md';
const optee = process.env.OPTEE_ARTICLE_SOURCE ?? '/private/tmp/optee-os-article-validation-2026-10-24';
const brew = '/opt/homebrew/opt/openssl';
const openssl = process.env.OPENSSL ?? (existsSync(brew) ? brew : undefined);
const article = readFileSync(post, 'utf8');
const work = mkdtempSync(join(tmpdir(), 'optee-storage-'));

function run(command, args, extra = {}) {
    const result = spawnSync(command, args, {
        cwd: work, encoding: 'utf8', timeout: 120000,
        env: { ...process.env, OPTEE: optee, ...(openssl && { OPENSSL: openssl }), ...extra },
    });
    if (result.error) throw result.error;
    assert.equal(result.status, 0, `${command} ${args.join(' ')}: ${result.stderr || result.stdout}`);
    return result.stdout;
}

function block(language, title) {
    const found = [...article.matchAll(/^```(\w+) title="([^"]+)"\n([\s\S]*?)^```/gm)]
        .find(match => match[1] === language && match[2] === title);
    assert.ok(found, `${title} is missing from the post`);
    return found[3];
}

const mocks = String.raw`
static int mode, opened, closed, reads;
TEE_Result TEE_OpenPersistentObject(uint32_t sid, const void *id, size_t len, uint32_t flags, TEE_ObjectHandle *object)
{
    assert(sid == TEE_STORAGE_PRIVATE && len == 14 && !memcmp(id, "policy-version", 14) && flags == TEE_DATA_FLAG_ACCESS_READ);
    if (mode == 1) return TEE_ERROR_ITEM_NOT_FOUND;
    opened++; *object = (TEE_ObjectHandle)(uintptr_t)1; return TEE_SUCCESS;
}
TEE_Result TEE_GetObjectInfo1(TEE_ObjectHandle object, TEE_ObjectInfo *info)
{
    assert(object == (TEE_ObjectHandle)(uintptr_t)1);
    if (mode == 2) return TEE_ERROR_CORRUPT_OBJECT;
    memset(info, 0, sizeof *info); info->dataSize = 4; return TEE_SUCCESS;
}
TEE_Result TEE_ReadObjectData(TEE_ObjectHandle object, void *buffer, size_t size, size_t *count)
{
    assert(object == (TEE_ObjectHandle)(uintptr_t)1 && size >= 4); reads++;
    if (mode == 3) return TEE_ERROR_STORAGE_NOT_AVAILABLE;
    memcpy(buffer, "test", 4); *count = 4; return TEE_SUCCESS;
}
void TEE_CloseObject(TEE_ObjectHandle object) { assert(object == (TEE_ObjectHandle)(uintptr_t)1); closed++; }
int main(void)
{
    static const TEE_Result want[] = { TEE_SUCCESS, TEE_ERROR_ITEM_NOT_FOUND, TEE_ERROR_CORRUPT_OBJECT, TEE_ERROR_STORAGE_NOT_AVAILABLE };
    unsigned char out[8]; size_t actual = 99;
    assert(read_config(out, sizeof out, NULL) == TEE_ERROR_BAD_PARAMETERS);
    assert(read_config(NULL, 4, &actual) == TEE_ERROR_BAD_PARAMETERS && !opened && !closed);
    for (mode = 0; mode < 4; mode++) {
        opened = closed = 0; actual = 99;
        assert(read_config(out, 8, &actual) == want[mode] && opened == (mode != 1) && opened == closed);
        assert(actual == (mode ? 0u : 4u));
    }
    mode = opened = closed = reads = 0;
    assert(read_config(out, 3, &actual) == TEE_ERROR_SHORT_BUFFER && actual == 4 && closed == 1 && !reads);
}
`;

try {
    assert.equal(run('git', ['-C', optee, 'rev-parse', 'HEAD']).trim(), '0919de0f7c79ad35ad3c8ace5f823ad1344b4716');
    assert.equal(run('git', ['-C', optee, 'status', '--porcelain', '--', 'core', 'lib']).trim(), '', 'the OP-TEE sources are modified');
    for (const [language, name] of [['c', 'shim.h'], ['c', 'store.c'], ['bash', 'build.sh'], ['bash', 'cases.sh']]) {
        writeFileSync(join(work, name), block(language, name));
    }
    const printed = article.match(/^```text\n(\[ default build[\s\S]*?)^```$/m)?.[1];
    assert.ok(printed, 'the output of cases.sh is missing from the post');
    for (const SAN of ['', '-fsanitize=address,undefined']) {
        run('sh', ['build.sh'], { SAN });
        assert.equal(run('sh', ['cases.sh']), printed, 'cases.sh prints something else');
    }

    writeFileSync(join(work, 'helper.c'), `#include <assert.h>\n#include <string.h>\n#undef __deprecated\n#undef __weak\n#undef __pure\n${block('c', 'ta-read-config.c')}${mocks}`);
    run('clang', ['-std=c11', '-Wall', '-Wextra', '-Werror', '-fsanitize=address,undefined',
        `-I${join(optee, 'lib/libutee/include')}`, `-I${join(optee, 'lib/libutils/ext/include')}`, 'helper.c', '-o', 'helper']);
    run('./helper', []);
    console.log(JSON.stringify({
        status: 'PASS', checks: ['storage cases equal the post, with and without sanitizers', 'TA helper closes on every path'],
        limits: 'Host build: no TrustZone, TA, RPMB, fuse or real monotonic counter.',
    }, null, 2));
} finally {
    rmSync(work, { recursive: true, force: true });
}
