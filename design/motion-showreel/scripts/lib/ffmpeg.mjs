// 只在实际使用时解析绝对路径，避免项目工作目录和子进程 cwd 影响可执行文件选择。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const windows = process.platform === 'win32';
const absolute = dir => path.isAbsolute(dir) && (!windows || /^[a-z]:[\\/]/i.test(dir));

function program(dir, name) {
  const file = path.join(dir, windows ? name + '.exe' : name);
  try {
    if (!fs.statSync(file).isFile()) return;
    fs.accessSync(file, fs.constants.X_OK);
    return file;
  } catch (error) {
    if (!['ENOENT', 'ENOTDIR', 'EACCES', 'EPERM'].includes(error.code)) throw error;
  }
}

function* defaults(home, env) {
  const config = path.join(home, '.config', 'motion-showreel', 'ffmpeg-dir.txt');
  let configured;
  try {
    configured = fs.readFileSync(config, 'utf8').trim();
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  if (configured) {
    if (!absolute(configured) || /[\r\n\0]/.test(configured)) throw new Error('请在 ' + config + ' 填写单行绝对目录');
    yield configured;
  }
  if (windows) {
    if (env.LOCALAPPDATA) {
      yield path.join(env.LOCALAPPDATA, 'Microsoft', 'WinGet', 'Links');
      yield path.join(env.LOCALAPPDATA, 'Programs', 'ffmpeg', 'bin');
    }
    yield path.join(home, 'scoop', 'apps', 'ffmpeg', 'current', 'bin');
    if (env.ProgramFiles) yield path.join(env.ProgramFiles, 'ffmpeg', 'bin');
    if (env.ProgramData) yield path.join(env.ProgramData, 'chocolatey', 'bin');
    if (env.SystemRoot) yield path.join(path.parse(env.SystemRoot).root, 'ffmpeg', 'bin');
  } else {
    yield path.join(home, '.local', 'bin');
    yield '/opt/homebrew/bin';
    yield '/usr/local/bin';
    yield '/usr/bin';
  }
}

export function resolveMediaTools(env = process.env, home = os.homedir()) {
  const explicit = env.MOTION_FFMPEG_DIR?.trim();
  if (explicit && !absolute(explicit)) throw new Error('MOTION_FFMPEG_DIR 必须是绝对目录');
  const paths = explicit ? [explicit] : (env.PATH || '').split(path.delimiter)
    .map(dir => dir.replace(/^"(.+)"$/, '$1')).filter(absolute);
  let ffmpeg, ffprobe;
  for (const dir of paths) {
    ffmpeg ??= program(dir, 'ffmpeg');
    ffprobe ??= program(dir, 'ffprobe');
    if (ffmpeg && ffprobe) return { ffmpeg, ffprobe };
  }
  if (!explicit) {
    for (const dir of defaults(home, env)) {
      if (!absolute(dir)) continue;
      const encoder = program(dir, 'ffmpeg');
      const probe = program(dir, 'ffprobe');
      if (encoder && probe) return { ffmpeg: encoder, ffprobe: probe };
    }
  }
  const missing = [!ffmpeg && 'ffmpeg', !ffprobe && 'ffprobe'].filter(Boolean).join('、');
  throw new Error('未找到可执行的 ' + missing + '，请将 MOTION_FFMPEG_DIR 指向包含两者的目录');
}

let resolved;
export function mediaTools() {
  return resolved ??= Object.freeze(resolveMediaTools());
}
