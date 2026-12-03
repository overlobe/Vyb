import * as fs from 'fs';
import * as path from 'path';
import type { IconPromptPreview } from '../shared/types';

/**
 * What a repo says about its own profile icon. Generated icons used to get
 * only the profile name ("Make a project icon for the project X…"), so the
 * only way to steer the concept was to rename the profile.
 *
 * Resolution, most specific first:
 *   1. `.vyb/icon.md` in the working directory — an explicit brief: the body
 *      says what the icon should show; optional frontmatter sets `palette`,
 *      `avoid` and a repo-relative `reference` image.
 *   2. The repo's docs — the README's title and opening paragraphs, else the
 *      package.json description — as context for choosing a metaphor.
 *   3. Nothing: the profile name alone, as before.
 */

export const ICON_BRIEF_RELATIVE = path.join('.vyb', 'icon.md');

/** Long enough for a title plus a paragraph or two; image models do worse
 * with walls of text, and only the gist matters for a metaphor. */
const MAX_CONCEPT_CHARS = 700;

const README_NAMES = ['README.md', 'readme.md', 'Readme.md', 'README.markdown', 'README'];

export interface IconBrief {
  concept: string | null;
  palette?: string;
  avoid?: string;
  /** Absolute path of the brief's reference image, when it exists. */
  reference?: string;
  source: 'brief' | 'docs' | 'name';
  /** Repo-relative file the concept came from. */
  sourceFile?: string;
}

function readText(file: string): string | null {
  try {
    if (!fs.statSync(file).isFile()) return null;
    return fs.readFileSync(file, 'utf-8');
  } catch {
    return null;
  }
}

/** Split `---` frontmatter (simple `key: value` lines, `#` comments) from the
 * body. Deliberately not YAML: the brief has three optional plain fields. */
function splitFrontmatter(text: string): { fields: Record<string, string>; body: string } {
  const fields: Record<string, string> = {};
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(text);
  if (!m) return { fields, body: text };
  for (const line of m[1].split(/\r?\n/)) {
    const kv = /^\s*([A-Za-z_-]+)\s*:\s*(.*?)\s*$/.exec(line);
    if (!kv || line.trim().startsWith('#')) continue;
    const value = kv[2].replace(/^["']|["']$/g, '').trim();
    if (value) fields[kv[1].toLowerCase()] = value;
  }
  return { fields, body: text.slice(m[0].length) };
}

/** Markdown → plain prose: no comments, HTML, images, badges, code, tables
 * or link targets. */
function plainProse(md: string): string {
  return md
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/```[\s\S]*?```/g, '')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[!\[[^\]]*\]\([^)]*\)\]\([^)]*\)/g, '')
    .replace(/<[^>]+>/g, '')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/[*_`]/g, '');
}

function clip(text: string): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  if (flat.length <= MAX_CONCEPT_CHARS) return flat;
  const cut = flat.slice(0, MAX_CONCEPT_CHARS);
  const lastStop = cut.lastIndexOf('. ');
  return (lastStop > MAX_CONCEPT_CHARS / 2 ? cut.slice(0, lastStop + 1) : cut) + '…';
}

/** The README's H1 and the prose under it, up to the next heading once there
 * is enough to go on. Tables, lists of links and badge rows are skipped. */
/** A block made only of links (a nav row such as "Download · Docs", or a row
 * of badges), in markdown or HTML. */
function isLinkRow(block: string): boolean {
  const links = block.match(/<a\b[^>]*>[\s\S]*?<\/a>|\[[^\]]*\]\([^)]*\)|<img\b[^>]*>/g) ?? [];
  if (links.length === 0) return false;
  const rest = block
    .replace(/<a\b[^>]*>[\s\S]*?<\/a>|\[[^\]]*\]\([^)]*\)|<img\b[^>]*>/g, '')
    .replace(/<\/?p\b[^>]*>|[·|•\-–—\s]/g, '');
  return rest.length === 0;
}

function readmeGist(md: string): string | null {
  const { body } = splitFrontmatter(md);
  // Many READMEs open with centred HTML (<h1 align="center">…): turn HTML
  // headings into markdown ones, drop link and badge rows, then flatten.
  const blocks = body
    .replace(/<!--[\s\S]*?-->/g, '')
    .split(/\n\s*\n/)
    .filter((b) => !isLinkRow(b))
    .map((b) => b.replace(/<h([1-6])\b[^>]*>([\s\S]*?)<\/h\1>/gi, (_m, level: string, text: string) => `${'#'.repeat(Number(level))} ${text.trim()}`))
    .map((b) => plainProse(b).trim())
    .filter(Boolean);
  const parts: string[] = [];
  let length = 0;
  for (const block of blocks) {
    const heading = /^(#{1,6})\s+(.*)$/.exec(block.split('\n')[0]);
    if (heading) {
      if (heading[1].length === 1 && parts.length === 0) {
        parts.push(`${heading[2].trim()}.`);
        continue;
      }
      if (length >= 150) break;
      continue;
    }
    if (/^\|/.test(block) || /^[-=]{3,}$/.test(block)) continue;
    parts.push(block);
    length += block.length;
    if (length >= MAX_CONCEPT_CHARS) break;
  }
  const text = clip(parts.join(' '));
  return text.length >= 20 ? text : null;
}

export function readIconBrief(workingDirectory: string | undefined): IconBrief {
  if (!workingDirectory) return { concept: null, source: 'name' };

  const briefText = readText(path.join(workingDirectory, ICON_BRIEF_RELATIVE));
  if (briefText !== null) {
    const { fields, body } = splitFrontmatter(briefText);
    const concept = clip(plainProse(body));
    let reference: string | undefined;
    if (fields.reference) {
      const abs = path.resolve(workingDirectory, fields.reference);
      if (fs.existsSync(abs)) reference = abs;
    }
    return {
      concept: concept || null,
      palette: fields.palette,
      avoid: fields.avoid,
      reference,
      source: 'brief',
      sourceFile: ICON_BRIEF_RELATIVE,
    };
  }

  for (const name of README_NAMES) {
    const text = readText(path.join(workingDirectory, name));
    const gist = text && readmeGist(text);
    if (gist) return { concept: gist, source: 'docs', sourceFile: name };
  }

  const pkg = readText(path.join(workingDirectory, 'package.json'));
  if (pkg) {
    try {
      const description = (JSON.parse(pkg) as { description?: unknown }).description;
      if (typeof description === 'string' && description.trim().length >= 10) {
        return { concept: clip(description), source: 'docs', sourceFile: 'package.json' };
      }
    } catch { /* not JSON — ignore */ }
  }

  return { concept: null, source: 'name' };
}

/** The text prompt sent to the image model. The first sentence is the one
 * Vyb has always sent, so icons without a brief, docs or typed prompt come
 * out as before.
 *
 * `profilePrompt` is what the user typed in the profile editor. It takes
 * the "what the icon should show" slot: it replaces a brief's body, and
 * the docs gist stays as context only. A brief's palette, avoid and
 * reference image apply either way. */
export function buildIconPrompt(projectName: string, stylePrefix: string, brief: IconBrief, profilePrompt?: string): string {
  const lines = [
    `Make a project icon for the project "${projectName}" that matches the following universe: ${stylePrefix}`,
  ];
  const subject = typeof profilePrompt === 'string' ? profilePrompt.trim() : '';
  if (subject) {
    if (brief.concept && brief.source === 'docs') {
      lines.push(`About the project (from its ${brief.sourceFile}), for context: ${brief.concept}`);
    }
    lines.push(`What the icon should show: ${subject}`);
    if (brief.concept && brief.source === 'docs') {
      lines.push('Do not draw any of the project description\'s words.');
    }
  } else if (brief.concept && brief.source === 'brief') {
    lines.push(`What the icon should show: ${brief.concept}`);
  } else if (brief.concept) {
    lines.push(
      `About the project (from its ${brief.sourceFile}): ${brief.concept}`,
      'Use this to choose one simple visual metaphor for the project. Do not draw any of its words.',
    );
  }
  if (brief.palette) lines.push(`Colour palette: ${brief.palette}.`);
  if (brief.avoid) lines.push(`Avoid: ${brief.avoid}.`);
  return lines.join('\n\n');
}

export function previewIconPrompt(projectName: string, stylePrefix: string, workingDirectory: string | undefined, profilePrompt?: string): IconPromptPreview {
  const brief = readIconBrief(workingDirectory);
  return {
    prompt: buildIconPrompt(projectName, stylePrefix, brief, profilePrompt),
    source: brief.source,
    sourceFile: brief.sourceFile,
    subjectFromProfile: Boolean(profilePrompt && profilePrompt.trim()),
    referenceFromBrief: brief.reference,
    briefPath: workingDirectory ? path.join(workingDirectory, ICON_BRIEF_RELATIVE) : undefined,
  };
}

/** Start a brief for the repo, seeded with whatever the docs say, unless
 * one exists. Returns its path, or null when it can't be written. */
export function createIconBrief(workingDirectory: string): string | null {
  const file = path.join(workingDirectory, ICON_BRIEF_RELATIVE);
  if (fs.existsSync(file)) return file;
  const seed = readIconBrief(workingDirectory);
  const intro = seed.concept
    ? `<!-- What should the icon show? Started from ${seed.sourceFile}; rewrite it as a picture. -->`
    : '<!-- What should the icon show? Describe one picture in plain words. -->';
  const text = [
    '---',
    '# All optional. Plain words; delete what you don\'t need.',
    'palette:',
    'avoid: text, letters',
    'reference:',
    '---',
    intro,
    '',
    seed.concept ?? '',
    '',
  ].join('\n');
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text, 'utf-8');
    return file;
  } catch {
    return null;
  }
}
