import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { isSupportedNode, npmCommand, runSetup, validateProject } from '../scripts/setup.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
function fixture({ manifestPatch = {}, lockPatch = {}, missingLock = false, invalidLock = false } = {}) {
  const manifest = {
    name: 'test-project', version: '1.0.0', type: 'module', engines: { node: '>=22.13.0' },
    scripts: { build: 'vite build', start: 'node server/index.mjs' },
    dependencies: { example: '1.0.0' }, ...manifestPatch,
  };
  const lock = {
    name: manifest.name, version: manifest.version, lockfileVersion: 3,
    packages: { '': { name: manifest.name, version: manifest.version, dependencies: manifest.dependencies } },
    ...lockPatch,
  };
  const reads = [];
  const read = filename => {
    const basename = path.basename(filename);
    reads.push(basename);
    if (basename === 'package.json') return JSON.stringify(manifest);
    if (basename === 'package-lock.json') {
      if (missingLock) throw new Error('ENOENT');
      return invalidLock ? '{broken' : JSON.stringify(lock);
    }
    throw new Error('Unexpected read (including any credential file)');
  };
  return { read, reads };
}

test('Node version floor accepts stable 22.13+ and rejects old, malformed and prerelease versions', () => {
  for (const version of ['22.13.0', 'v22.13.1', '22.99.0', '23.0.0', '24.0.0', '100.0.0']) {
    assert.equal(isSupportedNode(version), true, version);
  }
  for (const version of ['22.12.99', '22.0.0', '21.99.0', '20.19.0', '22.13', '22.13.0-rc.1', '24.0.0-nightly', 'invalid', '', null, 24]) {
    assert.equal(isSupportedNode(version), false, String(version));
  }
});

test('--check reads only package files, without installing or starting anything', async () => {
  const { read, reads } = fixture();
  let called = false;
  await runSetup({ args: ['--check'], version: '22.13.0', projectRoot: root, read,
    run: () => { called = true; }, log: () => {} });
  assert.equal(called, false);
  assert.deepEqual(reads, ['package.json', 'package-lock.json']);
});

test('--check requires a readable, valid and matching lock file', async () => {
  for (const options of [
    { missingLock: true }, { invalidLock: true }, { lockPatch: { lockfileVersion: 1 } },
    { lockPatch: { name: 'different-project' } }, { lockPatch: { version: '2.0.0' } },
    { lockPatch: { packages: {} } },
    { lockPatch: { packages: { '': { name: 'test-project', version: '1.0.0', dependencies: { example: '2.0.0' } } } } },
  ]) {
    const { read } = fixture(options);
    await assert.rejects(runSetup({ args: ['--check'], version: '24.0.0', projectRoot: root, read,
      run: () => assert.fail('No commands allowed'), log: () => {} }), /package-lock\.json/);
  }
});

test('package validation rejects missing scripts and incorrect Node requirement', () => {
  for (const manifestPatch of [{ scripts: {} }, { type: 'commonjs' }, { engines: { node: '>=20' } }]) {
    assert.throws(() => validateProject(root, fixture({ manifestPatch }).read), /package\.json/);
  }
});

test('unsupported Node and unexpected arguments fail before reading or running anything', async () => {
  for (const options of [ { version: '22.12.0', args: [] },
    { version: '24.0.0', args: ['--registry=https://example.com;anything'] },
    { version: '24.0.0', args: ['--check', '--check'] } ]) {
    await assert.rejects(runSetup({ ...options, read: () => assert.fail('No reads allowed'),
      run: () => assert.fail('No commands allowed'), log: () => {} }));
  }
});

test('normal setup installs from public registry, builds, then starts in the project root', async () => {
  const calls = [];
  await runSetup({ args: [], version: '24.0.0', projectRoot: root, read: fixture().read,
    run: async (args, options) => { calls.push({ args, cwd: options.cwd }); }, log: () => {} });
  assert.deepEqual(calls, [
    { args: ['ci', '--registry=https://registry.npmjs.org', '--include=dev'], cwd: root },
    { args: ['run', 'build'], cwd: root },
    { args: ['start'], cwd: root },
  ]);
});

test('install or build failure stops setup before the next step', async () => {
  for (const failAt of [1, 2]) {
    let calls = 0;
    await assert.rejects(runSetup({ args: [], version: '24.0.0', read: fixture().read,
      run: async () => { if (++calls === failAt) throw new Error('Command failed'); }, log: () => {} }), /Command failed/);
    assert.equal(calls, failAt);
  }
});

test('npm JS entry stays an argv element even when its path contains shell characters', () => {
  const entry = path.resolve(root, 'space & semicolon; folder', 'npm-cli.js');
  assert.deepEqual(npmCommand({ env: { npm_execpath: entry }, platform: 'win32', executable: '/runtime/node', exists: () => true }),
    { command: '/runtime/node', prefix: [entry] });
});

test('Windows falls back to bundled npm JS, never npm.cmd or a shell', () => {
  const executable = path.resolve(root, 'runtime', 'node.exe');
  const expected = path.join(path.dirname(executable), 'node_modules', 'npm', 'bin', 'npm-cli.js');
  assert.deepEqual(npmCommand({ env: {}, platform: 'win32', executable, exists: candidate => candidate === expected }),
    { command: executable, prefix: [expected] });
  assert.throws(() => npmCommand({ env: {}, platform: 'win32', executable, exists: () => false }), /无法定位 npm/);
  assert.deepEqual(npmCommand({ env: {}, platform: 'linux' }), { command: 'npm', prefix: [] });
});

test('real CLI --check succeeds without dependency installation, server or credential environment', () => {
  const result = spawnSync(process.execPath, [path.join(root, 'scripts/setup.mjs'), '--check'], {
    cwd: path.dirname(root), env: {}, encoding: 'utf8', timeout: 10000,
  });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /校验通过/);
  assert.doesNotMatch(result.stdout, /启动前台|API Key/);
});
