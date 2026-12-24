#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const REGISTRY = 'https://npm.pkg.github.com';
const REPOSITORY = 'https://github.com/xaclabs/osdi.git';
const LICENSE = 'MIT';

function fail(message) {
  console.error(`[pack-github-packages] ${message}`);
  process.exit(1);
}

function parseArgs(argv) {
  let version = '';
  let out = '.github-packages-dist';
  let publish = false;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--version') {
      version = argv[++i] ?? '';
    } else if (arg.startsWith('--version=')) {
      version = arg.slice('--version='.length);
    } else if (arg === '--out') {
      out = argv[++i] ?? '';
    } else if (arg.startsWith('--out=')) {
      out = arg.slice('--out='.length);
    } else if (arg === '--publish') {
      publish = true;
    } else if (arg === '--help' || arg === '-h') {
      console.log(
        'Usage: node scripts/pack-github-packages.mjs --version <semver> [--out <dir>] [--publish]',
      );
      process.exit(0);
    } else {
      fail(`Unknown argument: ${arg}`);
    }
  }
  if (!version) fail('--version <semver> is required');
  version = version.replace(/^v/, '').trim();
  if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/.test(version)) {
    fail(`Invalid semver version: ${version}`);
  }
  if (!out) fail('--out requires a directory');
  return { version, out: path.resolve(process.cwd(), out), publish };
}

function writeJson(filePath, value) {
  writeFileSync(filePath, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
}

function rewriteSharedImports(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      rewriteSharedImports(fullPath);
    } else if (entry.isFile() && /\.(?:ts|tsx|js|mjs|cjs)$/.test(entry.name)) {
      const original = readFileSync(fullPath, 'utf8');
      const rewritten = original.replace(/(['"])@osdi\/shared\1/g, '$1@xaclabs/osdi-shared$1');
      if (rewritten !== original) writeFileSync(fullPath, rewritten, 'utf8');
    }
  }
}

function packageBase(name, version, extra = {}) {
  return {
    name,
    version,
    description: extra.description ?? 'OSDI (Open-Source Developer Infrastructure) package',
    type: 'module',
    license: LICENSE,
    repository: REPOSITORY,
    publishConfig: { registry: REGISTRY },
    ...extra,
  };
}

function stageShared(outDir, version) {
  const stageDir = path.join(outDir, 'shared');
  mkdirSync(stageDir, { recursive: true });
  cpSync(path.join(ROOT, 'packages/shared/src'), path.join(stageDir, 'src'), {
    recursive: true,
  });
  writeJson(
    path.join(stageDir, 'package.json'),
    packageBase('@xaclabs/osdi-shared', version, {
      description: 'OSDI shared cryptographic and verification primitives',
      exports: {
        '.': {
          types: './src/index.ts',
          default: './src/index.ts',
        },
      },
      files: ['src'],
    }),
  );
  return stageDir;
}

function stageServer(outDir, version) {
  const stageDir = path.join(outDir, 'server');
  mkdirSync(stageDir, { recursive: true });
  cpSync(path.join(ROOT, 'packages/server/src'), path.join(stageDir, 'src'), {
    recursive: true,
  });
  cpSync(path.join(ROOT, 'packages/server/migrations'), path.join(stageDir, 'migrations'), {
    recursive: true,
  });
  rewriteSharedImports(path.join(stageDir, 'src'));

  const sourcePkg = JSON.parse(
    readFileSync(path.join(ROOT, 'packages/server/package.json'), 'utf8'),
  );
  const dependencies = {};
  for (const name of Object.keys(sourcePkg.dependencies ?? {}).sort()) {
    if (name === '@osdi/shared') continue;
    dependencies[name] = sourcePkg.dependencies[name];
  }
  dependencies['@xaclabs/osdi-shared'] = version;

  const exportsMap = {
    '.': {
      types: './src/index.ts',
      default: './src/index.ts',
    },
    './migrations': {
      types: './src/migrations.ts',
      default: './src/migrations.ts',
    },
    './oidc': {
      types: './src/lib/oidc.ts',
      default: './src/lib/oidc.ts',
    },
    './auth': {
      types: './src/lib/auth.ts',
      default: './src/lib/auth.ts',
    },
    './config': {
      types: './src/config.ts',
      default: './src/config.ts',
    },
    './app': {
      types: './src/app.ts',
      default: './src/app.ts',
    },
  };

  writeJson(
    path.join(stageDir, 'package.json'),
    packageBase('@xaclabs/osdi-server', version, {
      description: 'OSDI Cloudflare Worker API, ingestion engine, and D1 migrations',
      exports: exportsMap,
      files: ['src', 'migrations'],
      dependencies,
    }),
  );
  return stageDir;
}

function ensureWebBuild() {
  const distDir = path.join(ROOT, 'packages/web/dist');
  if (existsSync(path.join(distDir, 'index.html'))) return distDir;
  console.log('[pack-github-packages] Building @osdi/web because packages/web/dist is missing');
  const pnpm = process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm';
  execFileSync(pnpm, ['--filter', '@osdi/web', 'exec', 'vite', 'build'], {
    cwd: ROOT,
    stdio: 'inherit',
  });
  if (!existsSync(path.join(distDir, 'index.html'))) {
    fail('Web build did not produce packages/web/dist/index.html');
  }
  return distDir;
}

function stageWeb(outDir, version) {
  const distDir = ensureWebBuild();
  const stageDir = path.join(outDir, 'web');
  mkdirSync(stageDir, { recursive: true });
  cpSync(distDir, path.join(stageDir, 'dist'), { recursive: true });
  writeJson(
    path.join(stageDir, 'package.json'),
    packageBase('@xaclabs/osdi-web', version, {
      description: 'OSDI web single-page application bundle',
      files: ['dist'],
    }),
  );
  return stageDir;
}

function packPackage(stageDir, tarballsDir, expectedFiles) {
  const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
  const raw = execFileSync(npm, ['pack', '--json', '--pack-destination', tarballsDir], {
    cwd: stageDir,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    fail(`npm pack did not return JSON for ${path.basename(stageDir)}: ${raw}`);
  }
  const filename = Array.isArray(parsed) ? parsed[0]?.filename : undefined;
  if (!filename || typeof filename !== 'string') {
    fail(`npm pack did not produce a filename for ${path.basename(stageDir)}`);
  }
  const tarballPath = path.join(tarballsDir, path.basename(filename));
  if (!existsSync(tarballPath)) {
    fail(`Expected tarball was not created: ${tarballPath}`);
  }
  const size = statSync(tarballPath).size;
  if (size <= 0) fail(`Tarball is empty: ${tarballPath}`);

  const listing = execFileSync('tar', ['-tzf', tarballPath], { encoding: 'utf8' });
  const entries = new Set(
    listing
      .split('\n')
      .map((line) => line.trim().replace(/^\.\//, ''))
      .filter(Boolean),
  );
  for (const expected of expectedFiles) {
    const entry = expected.startsWith('package/') ? expected : `package/${expected}`;
    if (!entries.has(entry)) {
      fail(`Tarball ${path.basename(tarballPath)} is missing expected file: ${entry}`);
    }
  }
  return { tarballPath, size, filename: path.basename(tarballPath) };
}

function publishPackage(stageDir, env) {
  const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
  const pkg = JSON.parse(readFileSync(path.join(stageDir, 'package.json'), 'utf8'));
  console.log(`[pack-github-packages] Publishing ${pkg.name}@${pkg.version} to ${REGISTRY}`);
  execFileSync(npm, ['publish', '--registry', REGISTRY], {
    cwd: stageDir,
    env,
    stdio: 'inherit',
  });
}

function main() {
  const { version, out, publish } = parseArgs(process.argv.slice(2));
  rmSync(out, { recursive: true, force: true });
  const tarballsDir = path.join(out, 'tarballs');
  mkdirSync(tarballsDir, { recursive: true });

  const stages = [
    {
      name: 'shared',
      dir: stageShared(out, version),
      expected: ['package/package.json', 'package/src/index.ts'],
    },
    {
      name: 'server',
      dir: stageServer(out, version),
      expected: [
        'package/package.json',
        'package/src/index.ts',
        'package/src/migrations.ts',
        'package/src/lib/oidc.ts',
        'package/migrations/0001_init.sql',
      ],
    },
    {
      name: 'web',
      dir: stageWeb(out, version),
      expected: ['package/package.json', 'package/dist/index.html'],
    },
  ];

  const results = [];
  for (const stage of stages) {
    const packed = packPackage(stage.dir, tarballsDir, stage.expected);
    results.push({ package: stage.name, ...packed });
    console.log(
      `[pack-github-packages] Packed ${packed.filename} (${packed.size} bytes) for ${stage.name}`,
    );
  }

  if (publish) {
    let publishEnv = process.env;
    let npmrcPath = null;
    if (process.env.NODE_AUTH_TOKEN) {
      npmrcPath = path.join(out, '.npmrc');
      writeFileSync(
        npmrcPath,
        `@xaclabs:registry=${REGISTRY}\n//npm.pkg.github.com/:_authToken=${process.env.NODE_AUTH_TOKEN}\n`,
        { encoding: 'utf8', mode: 0o600 },
      );
      publishEnv = { ...process.env, NPM_CONFIG_USERCONFIG: npmrcPath };
    }
    try {
      for (const stage of stages) {
        publishPackage(stage.dir, publishEnv);
      }
    } finally {
      if (npmrcPath) rmSync(npmrcPath, { force: true });
    }
  }

  console.log(
    JSON.stringify(
      {
        version,
        out,
        published: publish,
        tarballs: results.map((result) => result.tarballPath),
      },
      null,
      2,
    ),
  );
}

main();
