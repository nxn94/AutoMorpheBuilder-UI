// ─────────────────────────────────────────────────────────────────────────────
// Hand-rolled schema validator. Mirrors the rules in
//   AutoMorpheBuilder/schemas/config.schema.json
// and the cross-key semantic checks in
//   AutoMorpheBuilder/.github/scripts/validate-config.js
//
// Returns { valid: boolean, errors: [{path, message}] }.
// We avoid vendoring ajv (~250KB) by implementing only what the UI generates.
// ─────────────────────────────────────────────────────────────────────────────

export const SCHEMA_VERSION = '1.0';

// Regexes copied verbatim from schemas/config.schema.json
const RE_PKG_ID       = /^[A-Za-z][A-Za-z0-9_]*(\.[A-Za-z][A-Za-z0-9_]*)+$/;
export const PATCH_SOURCE = /^(?:(?:codeberg:)?[A-Za-z0-9_][A-Za-z0-9_.+-]*\/[A-Za-z0-9_][A-Za-z0-9_.+-]*|gitlab:[A-Za-z0-9_][A-Za-z0-9_.+-]*(?:\/[A-Za-z0-9_][A-Za-z0-9_.+-]*)+)$/;
export const PATCH_SOURCE_FORMAT = 'GitHub owner/repo, GitLab gitlab:group[/subgroup]/project, or Codeberg codeberg:owner/repo';
const RE_SLUG         = /^[a-z0-9][a-z0-9-]*$/;
const RE_OWNER_REPO   = /^[^/\s]+\/[^/\s]+$/;
const RE_BRANCH       = /^[A-Za-z0-9._/-]+$/;
const RE_PIN_VERSION  = /^\d+(\.\d+)+$/;
const RE_PIN_TAG      = /^v?\d+(\.\d+)+([-.+][\w.-]+)?$/;
const RE_URI          = /^https?:\/\/\S+$/;

const ARCH_ENUM = ['arm64-v8a', 'armeabi-v7a', 'x86', 'x86_64'];
const CLI_BRANCH_ENUM = ['main', 'dev'];

function err(errors, path, message) { errors.push({ path, message }); }

const isMap = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const isSource = repo => typeof repo === 'string' && PATCH_SOURCE.test(repo);

function validateOptions(options, path, errors) {
  if (!isMap(options)) return err(errors, path, 'must be an object keyed by patch name');
  const seen = new Set();
  for (const [patch, settings] of Object.entries(options)) {
    const key = patch.toLowerCase();
    if (!patch || patch.includes('\0') || seen.has(key)) {
      err(errors, path, 'patch names must be non-empty, contain no NUL and be unique ignoring case');
    }
    seen.add(key);
    if (!isMap(settings) || !Object.keys(settings).length) {
      err(errors, path + '.' + patch, 'expected a non-empty object of settings');
      continue;
    }
    for (const [name, value] of Object.entries(settings)) {
      const location = [path, patch, name].join('.');
      if (!/^[^\s=\0]+$/.test(name)) err(errors, location, 'invalid option key');
      const valid = typeof value === 'boolean' ||
        (typeof value === 'string' && !value.includes('\0')) ||
        Number.isSafeInteger(value) ||
        (typeof value === 'number' && /^-?\d+\.\d+$/.test(String(value)));
      if (!valid) err(errors, location, 'expected text without NUL, a boolean, a safe integer or a plain decimal');
    }
  }
}

// Validate a single app entry. `path` is the dotted JSON path for error reporting.
export function validateApp(app, path, errors) {
  if (typeof app !== 'object' || app === null || Array.isArray(app)) {
    err(errors, path, 'must be an object');
    return;
  }
  const required = ['name', 'repo', 'branch'];
  for (const k of required) {
    if (!(k in app)) err(errors, `${path}.${k}`, 'required');
  }
  if ('name' in app && !RE_SLUG.test(String(app.name))) {
    err(errors, `${path}.name`, `must match ${RE_SLUG} (lowercase letters/digits/hyphens)`);
  }
  if ('repo' in app && !isSource(app.repo)) err(errors, path + '.repo', `expected ${PATCH_SOURCE_FORMAT}`);
  if ('source_package' in app && (typeof app.source_package !== 'string' || !RE_PKG_ID.test(app.source_package))) {
    err(errors, path + '.source_package', 'expected a valid original Android package ID');
  }
  if ('apk_version_mode' in app && !['recommended', 'experimental'].includes(app.apk_version_mode)) {
    err(errors, `${path}.apk_version_mode`, 'must be recommended or experimental');
  }
  if (app.apk_version_mode === 'experimental' && 'extra_patches' in app) {
    err(errors, `${path}.apk_version_mode`, 'experimental targets require additional_patch_repos instead of extra_patches');
  }
  if ('source_package' in app && /-v[0-9]/.test(app.name)) {
    err(errors, path + '.name', 'cannot contain -v followed by a digit (reserved for APK versions)');
  }
  if ('apkmirror_path' in app && !RE_OWNER_REPO.test(app.apkmirror_path)) {
    err(errors, path + '.apkmirror_path', 'expected publisher/package');
  }
  if ('min_sdk' in app && (!Number.isInteger(app.min_sdk) || app.min_sdk < 1 || app.min_sdk > 99)) {
    err(errors, path + '.min_sdk', 'must be an integer from 1 to 99');
  }
  if ('patch_options' in app) validateOptions(app.patch_options, path + '.patch_options', errors);
  if ('additional_patch_repos' in app) {
    const field = path + '.additional_patch_repos';
    const sources = app.additional_patch_repos;
    if (!Array.isArray(sources) || !sources.length || sources.some(source => !(isSource(source) || (
      isMap(source) && isSource(source.repo) && typeof source.branch === 'string' && RE_BRANCH.test(source.branch)
      && Object.keys(source).every(key => key === 'repo' || key === 'branch')
    )))) {
      err(errors, field, 'expected a non-empty list of repo slugs or { repo, branch } entries');
    } else {
      const repos = [app.repo, ...sources.map(source => typeof source === 'string' ? source : source.repo)]
        .map(repo => String(repo).toLowerCase());
      if (new Set(repos).size !== repos.length) err(errors, field, 'repositories must be distinct from each other and the primary source');
    }
    if ('extra_patches' in app) err(errors, field, 'do not combine with extra_patches');
  }
  if ('extra_patches' in app) {
    const field = path + '.extra_patches';
    if (!isMap(app.extra_patches)) err(errors, field, 'expected an object keyed by patch source');
    else for (const [source, names] of Object.entries(app.extra_patches)) {
      if (!isSource(source)) err(errors, field, `expected ${PATCH_SOURCE_FORMAT}`);
      if (!Array.isArray(names) || !names.length || names.some(n => typeof n !== 'string' || !n)) {
        err(errors, field + '.' + source, 'expected a non-empty list of patch names');
      }
    }
  }
  if ('branch' in app && !RE_BRANCH.test(String(app.branch))) {
    err(errors, `${path}.branch`, `must match ${RE_BRANCH}`);
  }
  if ('pin_version' in app && app.pin_version != null) {
    if (!RE_PIN_VERSION.test(String(app.pin_version))) {
      err(errors, `${path}.pin_version`, `must match ${RE_PIN_VERSION} (e.g. "20.44.38")`);
    }
  }
  if ('pin_patch_tag' in app && app.pin_patch_tag != null) {
    if (!RE_PIN_TAG.test(String(app.pin_patch_tag))) {
      err(errors, `${path}.pin_patch_tag`, `must match ${RE_PIN_TAG} (e.g. "v1.18.3" or "v1.24.0-dev.8")`);
    }
  }
  if ('display_name' in app && app.display_name != null) {
    if (typeof app.display_name !== 'string' || app.display_name.length < 1) {
      err(errors, `${path}.display_name`, 'must be a non-empty string');
    }
  }
}

export function validateConfig(cfg) {
  const errors = [];
  if (typeof cfg !== 'object' || cfg === null || Array.isArray(cfg)) {
    err(errors, '', 'config must be a JSON object');
    return { valid: false, errors };
  }

  if ('preferred_arch' in cfg && cfg.preferred_arch != null) {
    if (!ARCH_ENUM.includes(cfg.preferred_arch)) {
      err(errors, 'preferred_arch', `must be one of ${ARCH_ENUM.join(', ')}`);
    }
  }

  if ('auto_update_urls' in cfg && typeof cfg.auto_update_urls !== 'boolean') {
    err(errors, 'auto_update_urls', 'must be a boolean');
  }

  if ('telegram_changelog' in cfg && !['summary', 'full'].includes(cfg.telegram_changelog)) {
    err(errors, 'telegram_changelog', 'must be "summary" or "full"');
  }

  if ('honor_patch_opt_ins' in cfg && typeof cfg.honor_patch_opt_ins !== 'boolean') {
    err(errors, 'honor_patch_opt_ins', 'must be a boolean');
  }

  if (!('patch_repos' in cfg)) {
    err(errors, 'patch_repos', 'required');
  } else {
    const pr = cfg.patch_repos;
    if (typeof pr !== 'object' || pr === null || Array.isArray(pr)) {
      err(errors, 'patch_repos', 'must be an object');
    } else {
      const keys = Object.keys(pr);
      if (keys.length < 1) err(errors, 'patch_repos', 'must have at least one app');
      for (const pkgId of keys) {
        if (!RE_PKG_ID.test(pkgId)) {
          err(errors, `patch_repos.${pkgId}`, `key must be a valid Android package id matching ${RE_PKG_ID}`);
        }
        validateApp(pr[pkgId], `patch_repos.${pkgId}`, errors);
      }
    }
  }

  if (!('cli' in cfg)) {
    err(errors, 'cli', 'required');
  } else if (typeof cfg.cli !== 'object' || cfg.cli === null) {
    err(errors, 'cli', 'must be an object');
  } else {
    if (!('repo' in cfg.cli)) err(errors, 'cli.repo', 'required');
    else if (!RE_OWNER_REPO.test(String(cfg.cli.repo))) {
      err(errors, 'cli.repo', `must be "owner/repo" with no whitespace`);
    }
    if (!('branch' in cfg.cli)) err(errors, 'cli.branch', 'required');
    else if (!CLI_BRANCH_ENUM.includes(cfg.cli.branch)) {
      err(errors, 'cli.branch', `must be one of ${CLI_BRANCH_ENUM.join(', ')}`);
    }
  }

  if ('download_urls' in cfg && cfg.download_urls != null) {
    const du = cfg.download_urls;
    if (typeof du !== 'object' || du === null || Array.isArray(du)) {
      err(errors, 'download_urls', 'must be an object');
    } else {
      for (const pkgId of Object.keys(du)) {
        if (!RE_PKG_ID.test(pkgId)) {
          err(errors, `download_urls.${pkgId}`, `key must be a valid Android package id`);
          continue;
        }
        const versions = du[pkgId];
        if (typeof versions !== 'object' || versions === null || Array.isArray(versions)) {
          err(errors, `download_urls.${pkgId}`, 'must be an object');
          continue;
        }
        for (const v of Object.keys(versions)) {
          if (!RE_URI.test(String(versions[v]))) {
            err(errors, `download_urls.${pkgId}.${v}`, 'must be an http(s) URL');
          }
        }
      }
    }
  }

  // Cross-key semantic checks (mirror validate-config.js)
  if (cfg.patch_repos && typeof cfg.patch_repos === 'object') {
    const seen = new Map(); // name -> pkgId
    for (const [pkgId, app] of Object.entries(cfg.patch_repos)) {
      if (app && typeof app === 'object' && typeof app.name === 'string') {
        if (seen.has(app.name)) {
          err(errors, `patch_repos.${pkgId}.name`,
              `duplicate release name "${app.name}" (already used by ${seen.get(app.name)}) — release tags would collide`);
        } else {
          seen.set(app.name, pkgId);
        }
      }
    }
  }

  return { valid: errors.length === 0, errors };
}

// Validate patches.json shape: { repoSlug: { pkgId: { patchName: boolean } } }
export function validatePatches(p) {
  const errors = [];
  if (typeof p !== 'object' || p === null || Array.isArray(p)) {
    err(errors, '', 'patches.json must be an object keyed by repo slug');
    return { valid: false, errors };
  }
  for (const repoSlug of Object.keys(p)) {
    if (!isSource(repoSlug)) {
      err(errors, repoSlug, `expected ${PATCH_SOURCE_FORMAT}`);
    }
    const apps = p[repoSlug];
    if (typeof apps !== 'object' || apps === null || Array.isArray(apps)) {
      err(errors, repoSlug, 'must be an object keyed by package id');
      continue;
    }
    for (const pkgId of Object.keys(apps)) {
      if (!RE_PKG_ID.test(pkgId)) {
        err(errors, `${repoSlug}.${pkgId}`, 'key must be a valid Android package id');
        continue;
      }
      const patches = apps[pkgId];
      if (typeof patches !== 'object' || patches === null || Array.isArray(patches)) {
        err(errors, `${repoSlug}.${pkgId}`, 'must be an object keyed by patch name');
        continue;
      }
      for (const patchName of Object.keys(patches)) {
        const v = patches[patchName];
        if (v !== true && v !== false) {
          err(errors, `${repoSlug}.${pkgId}.${patchName}`, `must be true or false (got ${JSON.stringify(v)})`);
        }
      }
    }
  }
  return { valid: errors.length === 0, errors };
}
