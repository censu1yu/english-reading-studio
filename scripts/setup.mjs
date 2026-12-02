import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const MIN_NODE_VERSION = '22.13.0';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export function isSupportedNode(version) {
  if (typeof version !== 'string') return false;
  const match = /^v?(\d+)\.(\d+)\.(\d+)$/.exec(version);
  if (!match) return false;
  const [major, minor] = match.slice(1).map(Number);
  return major > 22 || (major === 22 && minor >= 13);
}

export function validateProject(projectRoot, read = readFileSync) {
  const json = filename => {
    let text;
    try { text = read(path.join(projectRoot, filename), 'utf8'); }
    catch { throw new Error(`无法读取 ${filename}。请下载完整项目（包含 package-lock.json），不要自动生成或删除锁文件。`); }
    try { return JSON.parse(text); }
    catch { throw new Error(`${filename} 不是有效的 JSON，请恢复项目原始文件。`); }
  };
  const manifest = json('package.json');
  if (!manifest || manifest.type !== 'module' || manifest.engines?.node !== `>=${MIN_NODE_VERSION}` ||
      !['build', 'start'].every(key => typeof manifest.scripts?.[key] === 'string' && manifest.scripts[key].trim())) {
    throw new Error('package.json 必须声明 ES module、Node >=22.13.0，以及 build/start 脚本。');
  }
  const lock = json('package-lock.json');
  const lockedRoot = lock?.packages?.[''];
  if (![2, 3].includes(lock?.lockfileVersion) || !lockedRoot ||
      lock.name !== manifest.name || lock.version !== manifest.version ||
      lockedRoot.name !== manifest.name || lockedRoot.version !== manifest.version) {
    throw new Error('package-lock.json 与 package.json 不匹配或格式不受支持，请恢复配套的锁文件。');
  }
  for (const field of ['dependencies', 'devDependencies', 'optionalDependencies']) {
    const expected = manifest[field] || {}, actual = lockedRoot[field] || {};
    if (Object.keys(expected).length !== Object.keys(actual).length ||
        Object.keys(expected).some(key => expected[key] !== actual[key])) {
      throw new Error('package-lock.json 的依赖与 package.json 不匹配，请由维护者更新锁文件后重试。');
    }
  }
  return manifest;
}

// npm.cmd cannot be spawned without a shell on Windows. Invoke npm's JS entry
// with the current Node executable instead; npm run setup supplies npm_execpath.
export function npmCommand({ env = process.env, platform = process.platform, executable = process.execPath, exists = existsSync } = {}) {
  const entry = env.npm_execpath;
  if (entry && path.isAbsolute(entry) && /(?:^|[\\/])npm-cli\.js$/i.test(entry) && exists(entry)) {
    return { command: executable, prefix: [entry] };
  }
  if (platform === 'win32') {
    const candidate = path.join(path.dirname(executable), 'node_modules', 'npm', 'bin', 'npm-cli.js');
    if (exists(candidate)) return { command: executable, prefix: [candidate] };
    throw new Error('无法定位 npm。请使用随 Node 安装的 npm，并通过 npm run setup 启动。');
  }
  return { command: 'npm', prefix: [] };
}

export function runNpm(args, { cwd = root, label = 'npm', env = process.env } = {}) {
  const { command, prefix } = npmCommand({ env });
  return new Promise((resolve, reject) => {
    const child = spawn(command, [...prefix, ...args], { cwd, env, stdio: 'inherit', shell: false });
    const interrupt = () => child.kill('SIGINT');
    const terminate = () => child.kill('SIGTERM');
    process.on('SIGINT', interrupt);
    process.on('SIGTERM', terminate);
    const cleanup = () => {
      process.off('SIGINT', interrupt);
      process.off('SIGTERM', terminate);
    };
    child.once('error', () => {
      cleanup();
      reject(new Error(`${label} 无法启动，请确认 npm 可用且项目目录可访问。`));
    });
    child.once('close', (code, signal) => {
      cleanup();
      if (signal === 'SIGINT' || signal === 'SIGTERM') {
        const error = new Error('已停止本地运行。');
        error.exitCode = signal === 'SIGINT' ? 130 : 143;
        reject(error);
      } else if (code !== 0) {
        reject(new Error(`${label} 失败（退出码 ${code ?? '未知'}）。请检查上方输出；安装失败时检查网络、公共 npm 源和锁文件，服务失败时检查端口及本地配置。`));
      } else resolve();
    });
  });
}

export async function runSetup({ args = process.argv.slice(2), version = process.versions.node, projectRoot = root, read = readFileSync, run = runNpm, log = console.log } = {}) {
  if (args.length > 1 || (args.length === 1 && args[0] !== '--check')) {
    throw new Error('用法：npm run setup [-- --check]。不接受其他参数。');
  }
  if (!isSupportedNode(version)) {
    throw new Error('需要稳定版 Node.js >=22.13.0（内置 node:sqlite）。请自行安装受支持的 Node；本脚本不会安装全局运行时。');
  }
  validateProject(projectRoot, read);
  log('Node 版本、package.json 和 package-lock.json 校验通过。');
  if (args[0] === '--check') return;
  log('安装项目依赖（公共 npm 源，不修改全局 npm 配置）…');
  await run(['ci', '--registry=https://registry.npmjs.org', '--include=dev'], { cwd: projectRoot, label: 'npm ci' });
  log('构建本地应用…');
  await run(['run', 'build'], { cwd: projectRoot, label: 'npm run build' });
  log('启动前台服务，默认地址：http://127.0.0.1:3188（如自行设置 PORT，以服务输出地址为准）。Ctrl+C 停止。');
  log('AI 不会自动配置。请在页面中填写自己的 API Key，或自行将 .env.example 复制为 .env 后填写；不要分享或上传 .env。');
  await run(['start'], { cwd: projectRoot, label: 'npm start' });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  runSetup().catch(error => {
    console.error(`Setup: ${error.message}`);
    process.exitCode = error.exitCode || 1;
  });
}
