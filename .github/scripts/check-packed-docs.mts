// Packs each package as npm publishes it, in a dry run, and fails when a relative link in its shipped Markdown points
// to a file the tarball lacks, or a path that the AGENTS.md block in guides/coding-agents.md names isn't in the core's
// tarball.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { posix } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url));
const core = packedFiles('.');

const brokenLinks = (['.', 'extensions'] as const).flatMap((dir) => {
  const shipped = dir === '.' ? core : packedFiles(dir);
  return [...shipped]
    .filter((path) => path.endsWith('.md'))
    .flatMap((page) =>
      relativeLinks(readFileSync(posix.join(root, dir, page), 'utf8'))
        .filter(
          (link) => link.startsWith('/') || !ships(shipped, posix.join(posix.dirname(page), link))
        )
        .map((link) => `${posix.join(dir, page)}: ${link} is not in the tarball`)
    );
});
const agentsPage = 'guides/coding-agents.md';
const blockPaths = agentsBlockPaths(readFileSync(posix.join(root, agentsPage), 'utf8'));
const problems = [
  ...brokenLinks,
  ...blockPaths
    .filter((path) => !ships(core, path))
    .map((path) => `${agentsPage}: the AGENTS.md block names ${path}, which is not in the tarball`),
];
if (problems.length) throw new Error([...new Set(problems)].join('\n'));
console.log(`${blockPaths.length} paths in the AGENTS.md block are in the tarball`);

function packedFiles(dir: string) {
  const [{ files }] = JSON.parse(
    execFileSync('npm', ['pack', '--dry-run', '--json', '--ignore-scripts', `./${dir}`], {
      cwd: root,
      encoding: 'utf8',
    })
  ) as [{ files: { path: string }[] }];
  return new Set(files.map((file) => file.path));
}

// Link targets without their #fragment, outside code, that have no scheme: https:, mailto:, doc:
function relativeLinks(markdown: string) {
  const prose = markdown.replace(/^```[\s\S]*?^```$/gm, '').replace(/`[^`\n]*`/g, '');
  return [
    ...prose.matchAll(/\]\(<?([^)\s>]+)>?(?:\s+"[^"]*")?\)/g),
    ...prose.matchAll(/^\[[^\]]+\]:\s+<?([^\s>]+)>?/gm),
    ...prose.matchAll(/\b(?:href|src)="([^"]+)"/g),
  ]
    .map(([, target]) => target.replace(/[#?].*/, ''))
    .filter((target) => target && !/^[a-z][a-z\d+.-]*:/i.test(target));
}

// The code spans of the block that are paths in the package: `guides/`, `README.md#requirements`
function agentsBlockPaths(page: string) {
  const block = page.match(
    /<!-- BEGIN:react-native-minimal-webview -->[\s\S]*?<!-- END:react-native-minimal-webview -->/
  )?.[0];
  if (!block)
    throw new Error(`${agentsPage}: no AGENTS.md block between its BEGIN and END markers`);
  return [...block.matchAll(/`([\w./-]+)(?:#[\w-]+)?`/g)]
    .map(([, span]) => span.replace(/^node_modules\/react-native-minimal-webview\//, ''))
    .filter((span) => span.includes('/') || /\.(md|ts)$/.test(span));
}

function ships(shipped: Set<string>, path: string) {
  const file = posix.normalize(path).replace(/\/$/, '');
  return shipped.has(file) || [...shipped].some((name) => name.startsWith(`${file}/`));
}
