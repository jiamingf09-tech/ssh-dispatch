import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUT_DIR = path.resolve(__dirname, '../resources/btop');

const TARGET_ARCHES = [
  {
    arch: 'x86_64',
    patterns: [
      'btop-x86_64-unknown-linux-musl.tar.gz',
      'btop-x86_64-linux-musl.tbz',
      'btop-x86_64-unknown-linux-musl.tbz'
    ]
  },
  {
    arch: 'aarch64',
    patterns: [
      'btop-aarch64-unknown-linux-musl.tar.gz',
      'btop-aarch64-linux-musl.tbz',
      'btop-aarch64-unknown-linux-musl.tbz'
    ]
  }
];

async function fetchJson(url) {
  const res = await fetch(url, {
    headers: {
      'User-Agent': 'ssh-dispatch-build/1.0',
      Accept: 'application/vnd.github+json'
    }
  });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} fetching ${url}`);
  }
  return res.json();
}

async function downloadFile(url, destPath) {
  const res = await fetch(url, {
    headers: { 'User-Agent': 'ssh-dispatch-build/1.0' },
    redirect: 'follow'
  });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} downloading ${url}`);
  }
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length < 100_000) {
    throw new Error(`Downloaded asset ${url} unexpectedly small (${buf.length} bytes)`);
  }
  await fs.writeFile(destPath, buf);
  const sha256 = crypto.createHash('sha256').update(buf).digest('hex');
  return { size: buf.length, sha256, finalUrl: res.url };
}

async function resolveDirectCandidates(archPatterns) {
  const urls = [];
  for (const name of archPatterns) {
    urls.push({
      name,
      url: `https://github.com/aristocratos/btop/releases/latest/download/${name}`
    });
  }
  for (const tag of ['v1.4.6', 'v1.4.4', 'v1.4.0']) {
    for (const name of archPatterns) {
      urls.push({
        name,
        url: `https://github.com/aristocratos/btop/releases/download/${tag}/${name}`
      });
    }
  }
  return urls;
}

async function main() {
  await fs.mkdir(OUT_DIR, { recursive: true });
  let release = null;
  try {
    release = await fetchJson('https://api.github.com/repos/aristocratos/btop/releases/latest');
  } catch (err) {
    console.warn(`GitHub API unavailable (${err.message}), falling back to direct release download URLs...`);
  }

  const version = release?.tag_name || 'latest-direct';
  const assets = Array.isArray(release?.assets) ? release.assets : [];

  const manifest = {
    version,
    fetchedAt: new Date().toISOString(),
    archives: {}
  };

  for (const target of TARGET_ARCHES) {
    let matchedAsset = null;
    for (const pattern of target.patterns) {
      matchedAsset = assets.find((a) => a.name === pattern);
      if (matchedAsset) break;
    }
    if (!matchedAsset && assets.length > 0) {
      matchedAsset = assets.find(
        (a) =>
          a.name.includes(target.arch) &&
          a.name.includes('linux-musl') &&
          (a.name.endsWith('.tar.gz') || a.name.endsWith('.tbz'))
      );
    }

    let result = null;
    let chosenName = null;
    let sourceUrl = null;

    if (matchedAsset) {
      chosenName = matchedAsset.name;
      sourceUrl = matchedAsset.browser_download_url;
      const isTbz = chosenName.endsWith('.tbz') || chosenName.endsWith('.tar.bz2');
      const canonicalName = `btop-${target.arch}-linux-musl${isTbz ? '.tbz' : '.tar.gz'}`;
      const destPath = path.join(OUT_DIR, canonicalName);
      console.log(`Downloading ${chosenName} -> ${canonicalName} ...`);
      result = await downloadFile(sourceUrl, destPath);
      manifest.archives[target.arch] = {
        filename: canonicalName,
        originalName: chosenName,
        compression: isTbz ? 'bzip2' : 'gzip',
        tarExtractFlag: isTbz ? '-xjf' : '-xzf',
        size: result.size,
        sha256: result.sha256,
        sourceUrl
      };
    } else {
      const candidates = await resolveDirectCandidates(target.patterns);
      for (const candidate of candidates) {
        const isTbz = candidate.name.endsWith('.tbz') || candidate.name.endsWith('.tar.bz2');
        const canonicalName = `btop-${target.arch}-linux-musl${isTbz ? '.tbz' : '.tar.gz'}`;
        const destPath = path.join(OUT_DIR, canonicalName);
        try {
          console.log(`Trying direct download ${candidate.url} ...`);
          result = await downloadFile(candidate.url, destPath);
          chosenName = candidate.name;
          sourceUrl = result.finalUrl || candidate.url;
          manifest.archives[target.arch] = {
            filename: canonicalName,
            originalName: chosenName,
            compression: isTbz ? 'bzip2' : 'gzip',
            tarExtractFlag: isTbz ? '-xjf' : '-xzf',
            size: result.size,
            sha256: result.sha256,
            sourceUrl
          };
          break;
        } catch (e) {
          console.warn(`  Skipped (${e.message})`);
        }
      }
      if (!result) {
        throw new Error(`Could not download static linux-musl btop asset for ${target.arch}`);
      }
    }

    console.log(`  OK (${(result.size / 1024).toFixed(1)} KB, sha256=${result.sha256.slice(0, 16)}...)`);
  }

  await fs.writeFile(path.join(OUT_DIR, 'manifest.json'), JSON.stringify(manifest, null, 2));
  console.log(`btop ${version} offline bundle ready in ${OUT_DIR}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
