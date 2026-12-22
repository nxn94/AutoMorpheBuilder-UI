import test from 'node:test';
import assert from 'node:assert/strict';
import { validateConfig, validatePatches } from '../assets/validate.js';

function config(app = {}) {
  return {
    cli: { repo: 'MorpheApp/morphe-desktop', branch: 'main' },
    honor_patch_opt_ins: true,
    patch_repos: {
      'org.Example.app': { name: 'sample', repo: 'gitlab:group/project', branch: 'main', ...app },
    },
  };
}

test('Builder settings work without APKMirror and with mixed-case package IDs', () => {
  const result = validateConfig(config({
    min_sdk: 30,
    extra_patches: { 'owner/repo': ['Another patch'] },
    patch_options: { Theme: { color: 'blue', size: 2.5, dark: false, count: 0 } },
  }));
  assert.deepEqual(result.errors, []);
  assert.deepEqual(validatePatches({ 'gitlab:group/project': { 'org.Example.app': { Theme: true } } }).errors, []);
});

test('all supported forges work as primary, managed, and named sources', () => {
  const additional_patch_repos = ['owner/patches', 'gitlab:other/sub/project', { repo: 'codeberg:owner/extra', branch: 'dev' }];
  assert.deepEqual(validateConfig(config({ additional_patch_repos })).errors, []);
  for (const repo of ['codeberg:owner/primary', 'gitlab:group/sub/project']) {
    assert.deepEqual(validateConfig(config({ repo, extra_patches: { 'gitlab:other/sub/project': ['A'], 'codeberg:owner/extra': ['B'] } })).errors, []);
    assert.deepEqual(validatePatches({ [repo]: { 'org.Example.app': { Theme: true } } }).errors, []);
  }
});

test('managed bundles reject duplicates and named extras', () => {
  assert.deepEqual(validateConfig(config({ additional_patch_repos: [
    { repo: 'owner/patches', branch: 'dev' }, { repo: 'gitlab:other/project', branch: 'main' },
  ] })).errors, []);
  for (const app of [
    { additional_patch_repos: [] },
    { additional_patch_repos: ['gitlab:GROUP/project'] },
    { additional_patch_repos: ['owner/patches', 'Owner/Patches'] },
    { additional_patch_repos: ['owner/patches', { repo: 'Owner/Patches', branch: 'dev' }] },
    { additional_patch_repos: [{ repo: 'owner/patches', branch: 'bad branch' }] },
    { additional_patch_repos: ['owner/patches'], extra_patches: { 'owner/repo': ['A'] } },
  ]) assert.equal(validateConfig(config(app)).valid, false);
});

test('parallel variants can share one source package with distinct build keys', () => {
  const cfg = config();
  cfg.patch_repos = Object.fromEntries(['stable', 'dev'].map(channel => [`org.Example.app.${channel}`, {
    name: `app-${channel}`, repo: 'owner/patches', branch: channel === 'stable' ? 'main' : 'dev', source_package: 'org.Example.app',
  }]));
  assert.deepEqual(validateConfig(cfg).errors, []);
  cfg.patch_repos['org.Example.app.dev'].source_package = 'not/a/package';
  assert.ok(validateConfig(cfg).errors.some(({ path }) => path.endsWith('.source_package')));
});

test('APK version mode is independent of branch and rejects unsupported values', () => {
  assert.equal(validateConfig(config({ branch: 'main', apk_version_mode: 'experimental' })).valid, true);
  assert.equal(validateConfig(config({ branch: 'dev', apk_version_mode: 'recommended' })).valid, true);
  for (const app of [{ apk_version_mode: 'beta' }, { apk_version_mode: null },
    { apk_version_mode: 'experimental', extra_patches: { 'owner/repo': ['A'] } }]) {
    assert.ok(validateConfig(config(app)).errors.some(e => e.path.endsWith('.apk_version_mode')));
  }
});

test('opt-ins require a boolean', () => {
  assert.equal(validateConfig({ ...config(), honor_patch_opt_ins: 'false' }).valid, false);
});

test('Telegram changelog mode accepts summary and full, but rejects other values', () => {
  for (const mode of ['summary', 'full']) {
    assert.equal(validateConfig({ ...config(), telegram_changelog: mode }).valid, true);
  }
  for (const mode of ['compact', true, null]) {
    const { errors } = validateConfig({ ...config(), telegram_changelog: mode });
    assert.ok(errors.some(e => e.path === 'telegram_changelog'));
  }
});

test('invalid app settings identify the offending field', () => {
  for (const [field, values] of Object.entries({
    min_sdk: [0, 100, 1.5, '30', null],
    apkmirror_path: [''],
    repo: ['gitlab:group/../project', 'codeberg:g/sub/p', 'other:group/project'],
    extra_patches: [[], { 'other:g/p': ['A'] }, { 'g/p': [] }, { 'g/p': [''] }],
    patch_options: [
      null, { A: {} }, { A: { x: 1 }, a: { x: 2 } }, { A: { 'x=y': true } },
      { A: { x: ['a'] } }, { A: { x: 2 ** 53 } }, { A: { x: 'a\0b' } },
    ],
  })) {
    for (const value of values) {
      const { errors } = validateConfig(config({ [field]: value }));
      assert.ok(errors.some(e => e.path.startsWith('patch_repos.org.Example.app.' + field)), JSON.stringify(value));
    }
  }
});
