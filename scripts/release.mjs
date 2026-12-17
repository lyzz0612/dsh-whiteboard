/**
 * Build the GitHub Release tarball for the version in package.json.
 *
 * Usage: node scripts/release.mjs [v0.3.1]
 *
 * Runs `npm pack` (whose prepack hook runs tests and the production build),
 * then verifies the artifact, prints its SHA-256, and prints the gh command
 * that uploads it. It never publishes the release itself.
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const pkg = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'));
const tag = `v${pkg.version}`;
const requested = process.argv[2];
if (requested !== undefined && requested !== tag && requested !== pkg.version) {
  throw new Error(`Requested ${requested}, but package.json is ${pkg.version}; bump the version first.`);
}
const artifactName = `dsh-whiteboard-${pkg.version}.tgz`;
const artifact = join(root, artifactName);

// A release artifact must come from committed sources, not a dirty tree.
const status = execFileSync('git', ['status', '--porcelain', '--untracked-files=no'], { cwd: root, encoding: 'utf8' });
if (status.trim() !== '') throw new Error('Working tree has uncommitted changes; commit or stash them before building a release.');
try { await stat(join(root, 'node_modules/esbuild')); }
catch { throw new Error('Missing dev dependencies; run: npm ci --legacy-peer-deps --ignore-scripts'); }

await rm(artifact, { force: true });
execFileSync(process.platform === 'win32' ? 'npm.cmd' : 'npm', ['pack'], { cwd: root, stdio: 'inherit' });

const size = (await stat(artifact)).size;
if (size === 0) throw new Error(`${artifactName} is empty`);

const frame = await mkdtemp(join(tmpdir(), 'dsh-whiteboard-release-'));
try {
  execFileSync('tar', ['-xzf', artifact, '-C', frame], { stdio: 'inherit' });
  const packed = join(frame, 'package');
  const packedManifest = JSON.parse(await readFile(join(packed, 'package.json'), 'utf8'));
  if (packedManifest.name !== pkg.name || packedManifest.version !== pkg.version) {
    throw new Error(`Packed manifest is ${packedManifest.name}@${packedManifest.version}, expected ${pkg.name}@${pkg.version}`);
  }
  if (packedManifest.dsh?.bundle?.patch !== './cordis.patch.yml') throw new Error('Packed manifest lost dsh.bundle.patch');
  for (const relative of ['lib/index.js', 'lib/client.js', 'cordis.patch.yml', 'README.md', 'LICENSE']) {
    const entry = await stat(join(packed, relative));
    if (!entry.isFile() || entry.size === 0) throw new Error(`Packed file ${relative} is missing or empty`);
  }
  const assets = JSON.parse(await readFile(join(packed, 'lib/assets-manifest.json'), 'utf8'));
  if (!Array.isArray(assets) || assets.length === 0) throw new Error('Packed font manifest is empty');
  for (const relative of assets) {
    const entry = await stat(join(packed, 'lib/assets', relative));
    if (!entry.isFile() || entry.size === 0) throw new Error(`Packed font ${relative} is missing or empty`);
  }
  const entries = execFileSync('tar', ['-tzf', artifact], { encoding: 'utf8' }).split('\n').filter(Boolean);
  if (entries.some(entry => entry.startsWith('package/node_modules/'))) throw new Error('Packed artifact contains node_modules');
  const sha256 = createHash('sha256').update(await readFile(artifact)).digest('hex');
  console.log(`\nRelease artifact: ${artifact}`);
  console.log(`Files: ${entries.length}, size: ${(size / 1024 / 1024).toFixed(1)} MiB`);
  console.log(`SHA-256: ${sha256}`);
  console.log(`\nPublish with:\n  gh release create ${tag} ${artifactName} --title ${tag} --generate-notes`);
} finally {
  await rm(frame, { recursive: true, force: true });
}
