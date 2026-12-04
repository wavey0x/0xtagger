import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, readSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const version = '156.0.8078.80';
const builds = {
  'linux-arm64': {
    archive: 'linux-arm64/chrome-linux-arm64.zip',
    executable: 'chrome-linux-arm64/chrome',
    sha256: '1f496a826c9ba4d6a5f5bf2de686145fe718528c2cc3dbeb96b5893b89653724',
    executableSha256: '814ed1914d7193bce033337823f3a05aefff1f3534867bce1740f4f235430c36',
  },
  'darwin-arm64': {
    archive: 'mac-arm64/chrome-mac-arm64.zip',
    executable: 'chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing',
    sha256: '8bc590d1b1acac042a000234c768f31830f25a3983a83ed5e067114c87c4cad1',
    executableSha256: 'c6279ef2230d17c6007ea1dc5342b67b0e6b0860741392de8eb0306aaeced292',
    engine: 'chrome-mac-arm64/Google Chrome for Testing.app/Contents/Frameworks/Google Chrome for Testing Framework.framework/Versions/156.0.8078.80/Google Chrome for Testing Framework',
    engineSha256: 'ae588e7c5543421b35fc4c41298ab9b7584b41b76e7819f77e24d8224879156f',
  },
  'darwin-x64': {
    archive: 'mac-x64/chrome-mac-x64.zip',
    executable: 'chrome-mac-x64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing',
    sha256: '672b79dc79fdf28bb2ec9787b7fa33810c2b3cfd946a0fb4d3b72775f4e6fd9a',
    executableSha256: '48ba2a2fd52cf22b498fa7c6c2ded3e4e34b31954fff09d56da6aa0a31894010',
    engine: 'chrome-mac-x64/Google Chrome for Testing.app/Contents/Frameworks/Google Chrome for Testing Framework.framework/Versions/156.0.8078.80/Google Chrome for Testing Framework',
    engineSha256: 'a698b7430fd88030d40dc053b250d9a5f4c48e3be4d20fa8b075a924af43112c',
  },
  'linux-x64': {
    archive: 'linux64/chrome-linux64.zip',
    executable: 'chrome-linux64/chrome',
    sha256: 'b711c720f774be355197f32edf37e0651418ba036d92446ee2da19ac017540a7',
    executableSha256: '1bcad71ad1bff85955db13c6d8dd9f32374934d5a5cb079b526c46fb51f9bd97',
  },
  'win32-ia32': {
    archive: 'win32/chrome-win32.zip',
    executable: 'chrome-win32/chrome.exe',
    sha256: '191a656d22c7ebd345bf13c20f04100bd37ed35170e9070dc0ddfd425109ac66',
    executableSha256: '78e40a5630e8240adf70c99ed943e535ffa90f66f0e1e6370ac129370a9dd22f',
    engine: 'chrome-win32/chrome.dll',
    engineSha256: 'b5380fb0e889c1964c255df44c45bf76fb319072f32ed20eee623f334aa85228',
  },
  'win32-x64': {
    archive: 'win64/chrome-win64.zip',
    executable: 'chrome-win64/chrome.exe',
    sha256: '16edb57d6107bf1c48a7c149b8d78b155fe614410093796dd72441fd6640540f',
    executableSha256: 'a0dfad5ef821278fd97fba81bbc485f48969e376b9c82c4301dbdcd6644ba054',
    engine: 'chrome-win64/chrome.dll',
    engineSha256: 'f9a55d001f5e2dfeb51a65a71f1298e24822302f4274d0b510a792d543d5c32d',
  },
};

const build = builds[`${process.platform}-${process.arch}`];
if (!build) throw new Error(`No pinned test browser for ${process.platform}-${process.arch}`);

const cache = fileURLToPath(new URL('../node_modules/.cache/0xtagger-test-browser/', import.meta.url));
const browserDir = join(cache, `${version}-${process.platform}-${process.arch}`);
const browserPath = join(browserDir, build.executable);
const enginePath = join(browserDir, build.engine || build.executable);
const marker = join(browserDir, '.archive-sha256');

function sha256File(path) {
  const hash = createHash('sha256');
  const buffer = Buffer.allocUnsafe(1024 * 1024);
  const fd = openSync(path, 'r');
  try {
    for (let size; (size = readSync(fd, buffer, 0, buffer.length, null)) > 0;) hash.update(buffer.subarray(0, size));
  } finally {
    closeSync(fd);
  }
  return hash.digest('hex');
}

function verifiedBrowser() {
  return existsSync(browserPath) && existsSync(enginePath) && existsSync(marker) &&
    readFileSync(marker, 'utf8').trim() === build.sha256 &&
    sha256File(browserPath) === build.executableSha256 &&
    (enginePath === browserPath || sha256File(enginePath) === build.engineSha256);
}

export function testBrowserLaunchOptions() {
  if (!verifiedBrowser()) throw new Error('Patched test browser missing or invalid. Run `npm run browser:install`.');
  return { executablePath: browserPath, chromiumSandbox: !process.env.CI };
}

function install() {
  if (verifiedBrowser()) {
    console.log(`${browserPath} (${version})`);
    return;
  }
  rmSync(browserDir, { recursive: true, force: true });
  mkdirSync(cache, { recursive: true });
  const staging = mkdtempSync(join(cache, '.install-'));
  try {
    const archive = join(staging, 'chrome.zip');
    const url = `https://storage.googleapis.com/chrome-for-testing-public/${version}/${build.archive}`;
    execFileSync('curl', ['--fail', '--location', '--silent', '--show-error', '--retry', '3', '--output', archive, url]);
    const digest = sha256File(archive);
    if (digest !== build.sha256) throw new Error(`Test browser download failed SHA-256 verification: ${digest}`);
    const unpacked = join(staging, 'unpacked');
    mkdirSync(unpacked);
    if (process.platform === 'win32') execFileSync('tar', ['-xf', archive, '-C', unpacked]);
    else execFileSync('unzip', ['-q', archive, '-d', unpacked]);
    if (!existsSync(join(unpacked, build.executable))) throw new Error('Test browser archive is missing its executable');
    writeFileSync(join(unpacked, '.archive-sha256'), `${build.sha256}\n`);
    renameSync(unpacked, browserDir);
    if (!verifiedBrowser()) throw new Error('Installed test browser failed verification');
    console.log(`${browserPath} (${version})`);
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) install();
