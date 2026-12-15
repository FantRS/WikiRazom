import { execFileSync } from 'node:child_process';

const excludedDirs = new Set([
  '.git', 'node_modules', 'vendor', 'vendors', 'build', 'dist', 'coverage',
  'out', 'target', 'bin', 'obj', 'data', 'uploads', 'backups', 'cache',
  'tmp', 'temp', 'secrets', 'patches', 'patch',
]);
const sourceExtensions = new Set([
  '.js', '.jsx', '.mjs', '.cjs', '.ts', '.tsx', '.mts', '.cts', '.json',
  '.html', '.css', '.scss', '.sass', '.less', '.md', '.mdx', '.txt',
  '.py', '.pyi', '.sh', '.bash', '.ps1', '.psm1', '.psd1', '.bat', '.cmd',
  '.c', '.h', '.cc', '.cpp', '.hpp', '.cs', '.go', '.rs', '.java', '.kt',
  '.kts', '.swift', '.rb', '.php', '.sql', '.xml', '.yaml', '.yml', '.toml',
  '.ini', '.conf', '.config', '.vue', '.svelte', '.graphql', '.gql', '.proto',
  '.ex', '.exs', '.erl', '.hrl', '.hs', '.lhs', '.scala', '.sc', '.clj',
  '.cljs', '.cljc', '.edn', '.elm', '.dart', '.r', '.lua', '.pl',
  '.pm', '.mk', '.gradle', '.tf', '.hcl',
]);

function isSourcePath(path) {
  const parts = path.split('/');
  if (parts.some((part) => excludedDirs.has(part.toLowerCase()))) return false;
  if (parts.some((part) => /^(?:\.env|secret|credential|credentials|private[-_.]?key)/i.test(part))) return false;
  if (/\.(?:patch|diff)$/i.test(path) || /(?:^|\/)patch_[^/]*\.(?:py|js)$/i.test(path) || /(?:^|\/)patch\.js$/i.test(path)) return false;
  if (parts.some((part) => /\.secret\./i.test(part))) return false;
  const name = parts.at(-1);
  if (/^(?:dockerfile|makefile|justfile)$/i.test(name)) return true;
  const ext = name.includes('.') ? name.slice(name.lastIndexOf('.')) : '';
  if (!sourceExtensions.has(ext) && !sourceExtensions.has(ext.toLowerCase())) return false;
  if (/\.(?:min\.(?:js|css)|lock|map)$/i.test(name)) return false;
  return true;
}

export function snapshot(repo, ref = 'HEAD') {
  const git = (args) => execFileSync('git', args, {
    cwd: repo,
    env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, GIT_TERMINAL_PROMPT: "0" },
    encoding: 'buffer',
    maxBuffer: 64 * 1024 * 1024,
    windowsHide: true,
  });
  const commit = git(['rev-parse', '--verify', '--end-of-options', `${ref}^{commit}`]).toString('ascii').trim();
  const records = git(['ls-tree', '-r', '-z', '--full-tree', commit]).toString('utf8').split('\0');
  const files = [];
  for (const record of records) {
    if (!record) continue;
    const tab = record.indexOf('\t');
    if (tab < 0) continue;
    const [mode, type, oid] = record.slice(0, tab).split(' ');
    const path = record.slice(tab + 1);
    if (type === 'blob' && /^100[0-7]{3}$/.test(mode) && isSourcePath(path)) files.push({ path, oid });
  }
  files.sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
  return { commit, files };
}

export function changes(before, after) {
  const oldFiles = new Map(before.files.map(({ path, oid }) => [path, oid]));
  const newFiles = new Map(after.files.map(({ path, oid }) => [path, oid]));
  const added = [], removed = [], changed = [];
  for (const [path, oid] of newFiles) {
    if (!oldFiles.has(path)) added.push(path);
    else if (oldFiles.get(path) !== oid) changed.push(path);
  }
  for (const path of oldFiles.keys()) if (!newFiles.has(path)) removed.push(path);
  const sort = (items) => items.sort();
  return { added: sort(added), removed: sort(removed), changed: sort(changed) };
}
