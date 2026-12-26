import { createHash } from 'node:crypto';
import { existsSync, lstatSync, readdirSync, readFileSync, realpathSync, unlinkSync } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { BridgeError } from '../shared/errors.js';
import { atomicJson, readJson, sameDirectory } from '../shared/files.js';
import { atomicWriteText } from '../storage/atomic-file.js';
import { stateDirectory } from '../storage/state-directory.js';
import type { RoutingProfileMode, RoutingProfileScope } from '../types.js';

export const ROUTING_PROFILE_MAX_BYTES = 16 * 1024;
export const ROUTING_PROFILE_NAME_PATTERN = /^[a-z0-9][a-z0-9_-]{0,63}$/;
export const REPO_ROUTING_RELATIVE = path.join('.agybridge', 'routing.md');
const MAX_REPO_WALK_LEVELS = 8;
const MAX_EXTENDS_DEPTH = 4;
const CLOSE_FENCE = '[/agybridge task_routing_profile]';
const SAFE_CLOSE_FENCE = '[\\/agybridge task_routing_profile]';

const BUILTIN_NAMES = new Set(['default', 'autonomous']);
const ROUTING_ALIASES = new Map<string, string>([
  ['auto', 'autonomous'],
  ['negotiate', 'autonomous'],
]);

export interface RoutingProfileDocument {
  title?: string;
  mode?: RoutingProfileMode;
  extends?: string;
  profile?: string;
  summary?: string;
  updatedAt?: string;
  agy?: string[];
  codex?: string[];
  shared?: string[];
  body: string;
}

export interface RoutingProfileRecord extends RoutingProfileDocument {
  name: string;
  builtin: boolean;
  path?: string;
}

export type ResolvedRoutingSource = 'global' | 'project' | 'repo' | 'pair';

export interface ResolvedRoutingProfile {
  name: string;
  source: ResolvedRoutingSource;
  sourceDetail?: string;
  mode: RoutingProfileMode;
  extends?: string;
  title: string;
  summary?: string;
  agy: string[];
  codex: string[];
  shared: string[];
  body: string;
  revision: string;
  warning?: string;
  builtin: boolean;
  path?: string;
}

export const BUILTIN_ROUTING_PROFILES: Record<'default' | 'autonomous', RoutingProfileRecord> = {
  default: {
    name: 'default',
    builtin: true,
    title: 'Default Opinionated Split',
    mode: 'guided',
    summary: 'AGY leads UI/frontend, multimodal work, browser verification, wide fan-out, and user alignment; Codex leads backend, systems, concurrency, security, and test-heavy slices.',
    agy: [
      'UI, frontend, visual polish, and interactive browser verification',
      'Multimodal reading, image/asset generation, and user-facing summaries/alignment',
      'Wide read-only exploration or parallel subagent/workflow fan-out',
    ],
    codex: [
      'Backend, systems, concurrency, security, and performance-sensitive implementation',
      'Complex debugging, root-cause analysis, and test-heavy verification slices',
      'Independent code slices with explicit file ownership boundaries',
    ],
    shared: [
      'Small single-side tasks: skip upfront split talk and execute directly',
      'In plan/execute orchestrator mode, stress-test architecture and invariants before exiting plan mode',
      'Keep file ownership explicit when both peers edit concurrently',
    ],
    body: 'Use this default division as a starting guide rather than a rigid barrier. Always defer to explicit user instructions in the current turn or project rules.',
  },
  autonomous: {
    name: 'autonomous',
    builtin: true,
    title: 'Autonomous Peer Negotiation',
    mode: 'autonomous',
    summary: 'No fixed host preference; AGY and Codex assess each task together and divide work dynamically based on context, tooling, and live capacity.',
    agy: [],
    codex: [],
    shared: [
      'Skip upfront split talk for small or obvious single-side tasks',
      'For larger or multi-layer tasks, briefly agree on owner, explicit file boundaries, and verification before editing',
      'Assign work by live context, available tools, latency, and current load rather than fixed host labels',
    ],
    body: 'Both hosts are equal peers with no predetermined host-to-domain mapping. Negotiate ownership directly when collaboration helps, and respect explicit user directions first.',
  },
};

export function routingProfilesDirectory(home: string): string {
  return path.join(home, 'routing-profiles');
}

export function routingProjectsFile(home: string): string {
  return path.join(home, 'routing-projects.json');
}

export function isBuiltinRoutingProfile(name: string): boolean {
  return BUILTIN_NAMES.has(name);
}

export function isRoutingAlias(rawName: string): boolean {
  return ROUTING_ALIASES.has(rawName.trim().toLowerCase());
}

export function normalizeRoutingProfileName(rawName: string): string {
  const lowered = rawName.trim().toLowerCase();
  const canonical = ROUTING_ALIASES.get(lowered) ?? lowered;
  if (!ROUTING_PROFILE_NAME_PATTERN.test(canonical)) {
    throw new BridgeError(
      'invalid_routing_profile_name',
      `Invalid routing profile name "${rawName}". Use 1-64 chars matching [a-z0-9][a-z0-9_-]* (aliases: auto, negotiate -> autonomous).`,
    );
  }
  return canonical;
}

function assertMutableProfileName(rawName: string): string {
  const lowered = rawName.trim().toLowerCase();
  if (ROUTING_ALIASES.has(lowered)) {
    throw new BridgeError(
      'routing_profile_reserved',
      `"${rawName}" is a reserved alias for built-in profile "${ROUTING_ALIASES.get(lowered)}". Choose a different custom name.`,
    );
  }
  const name = normalizeRoutingProfileName(rawName);
  if (BUILTIN_NAMES.has(name)) {
    throw new BridgeError(
      'routing_profile_reserved',
      `"${name}" is a built-in routing profile and cannot be overwritten or deleted.`,
    );
  }
  return name;
}

function cleanText(text: string): string {
  return text.replace(/\0/g, '').replace(/\r\n?/g, '\n');
}

function unquoteScalar(value: string): string {
  const trimmed = value.trim();
  if (trimmed.length >= 2) {
    if (trimmed.startsWith('"') && trimmed.endsWith('"')) {
      try {
        const parsed = JSON.parse(trimmed);
        if (typeof parsed === 'string') return parsed;
      } catch {}
      return trimmed.slice(1, -1);
    }
    if (trimmed.startsWith("'") && trimmed.endsWith("'")) {
      return trimmed.slice(1, -1).replace(/''/g, "'");
    }
  }
  return trimmed;
}

function parseInlineList(value: string): string[] | undefined {
  const trimmed = value.trim();
  if (!trimmed.startsWith('[') || !trimmed.endsWith(']')) return undefined;
  const inner = trimmed.slice(1, -1).trim();
  if (!inner) return [];
  try {
    const parsed = JSON.parse(trimmed);
    if (Array.isArray(parsed)) return parsed.map(item => String(item).trim()).filter(Boolean);
  } catch {}
  return inner.split(',').map(item => unquoteScalar(item)).filter(Boolean);
}

function parseMode(value: string): RoutingProfileMode | undefined {
  const lowered = value.trim().toLowerCase();
  if (lowered === 'guided' || lowered === 'autonomous' || lowered === 'custom') return lowered;
  if (lowered === 'auto' || lowered === 'negotiate') return 'autonomous';
  return undefined;
}

export function parseRoutingProfileMarkdown(raw: string): RoutingProfileDocument {
  const cleaned = cleanText(raw);
  const lines = cleaned.split('\n');
  if (lines[0]?.trim() !== '---') {
    return { body: cleaned.trim() };
  }
  let closeIndex = -1;
  for (let i = 1; i < lines.length; i++) {
    if (lines[i]!.trim() === '---') {
      closeIndex = i;
      break;
    }
  }
  if (closeIndex === -1) {
    return { body: cleaned.trim() };
  }
  const headerLines = lines.slice(1, closeIndex);
  const body = lines.slice(closeIndex + 1).join('\n').trim();
  const doc: RoutingProfileDocument = { body };
  let activeArrayKey: 'agy' | 'codex' | 'shared' | undefined;
  for (const line of headerLines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const itemMatch = /^-\s+(.*)$/.exec(trimmed);
    if (itemMatch && activeArrayKey) {
      const value = unquoteScalar(itemMatch[1]!);
      if (value) {
        doc[activeArrayKey] ??= [];
        doc[activeArrayKey]!.push(value);
      }
      continue;
    }
    const kvMatch = /^([A-Za-z_][A-Za-z0-9_-]*):\s*(.*)$/.exec(line);
    if (!kvMatch) {
      activeArrayKey = undefined;
      continue;
    }
    const key = kvMatch[1]!.toLowerCase();
    const rawValue = kvMatch[2] ?? '';
    activeArrayKey = undefined;
    if (key === 'agy' || key === 'codex' || key === 'shared') {
      if (!rawValue.trim()) {
        doc[key] = [];
        activeArrayKey = key;
      } else {
        const inline = parseInlineList(rawValue);
        doc[key] = inline ?? [unquoteScalar(rawValue)].filter(Boolean);
      }
      continue;
    }
    const scalar = unquoteScalar(rawValue);
    if (!scalar) continue;
    if (key === 'title') doc.title = scalar;
    else if (key === 'mode') {
      const mode = parseMode(scalar);
      if (mode) doc.mode = mode;
    } else if (key === 'extends') doc.extends = scalar;
    else if (key === 'profile') doc.profile = scalar;
    else if (key === 'summary') doc.summary = scalar;
    else if (key === 'updated_at') doc.updatedAt = scalar;
  }
  return doc;
}

function formatScalar(value: string): string {
  const cleaned = cleanText(value).replace(/\n/g, ' ').trim();
  if (/^[A-Za-z0-9_./:-]+$/.test(cleaned) && !['true', 'false', 'null'].includes(cleaned.toLowerCase())) {
    return cleaned;
  }
  return JSON.stringify(cleaned);
}

function normalizeList(values: string[] | undefined): string[] | undefined {
  if (values === undefined) return undefined;
  return values.map(item => cleanText(item).replace(/\n/g, ' ').trim()).filter(Boolean);
}

export function serializeRoutingProfileMarkdown(doc: RoutingProfileDocument): string {
  const header: string[] = [];
  if (doc.title?.trim()) header.push(`title: ${formatScalar(doc.title)}`);
  if (doc.mode) header.push(`mode: ${doc.mode}`);
  if (doc.extends?.trim()) header.push(`extends: ${formatScalar(doc.extends)}`);
  if (doc.profile?.trim()) header.push(`profile: ${formatScalar(doc.profile)}`);
  if (doc.summary?.trim()) header.push(`summary: ${formatScalar(doc.summary)}`);
  for (const key of ['agy', 'codex', 'shared'] as const) {
    const items = normalizeList(doc[key]);
    if (items && items.length > 0) {
      header.push(`${key}:`);
      for (const item of items) header.push(`  - ${formatScalar(item)}`);
    }
  }
  if (doc.updatedAt?.trim()) header.push(`updated_at: ${formatScalar(doc.updatedAt)}`);
  const body = cleanText(doc.body).trim();
  if (header.length === 0) return body ? body + '\n' : '';
  return `---\n${header.join('\n')}\n---\n${body ? '\n' + body + '\n' : ''}`;
}

function hasRoutingContent(doc: RoutingProfileDocument): boolean {
  return Boolean(
    doc.body.trim()
    || doc.summary?.trim()
    || doc.extends?.trim()
    || doc.profile?.trim()
    || doc.agy?.some(item => item.trim())
    || doc.codex?.some(item => item.trim())
    || doc.shared?.some(item => item.trim()),
  );
}

function assertByteLimit(text: string, label: string): void {
  const bytes = Buffer.byteLength(text, 'utf8');
  if (bytes > ROUTING_PROFILE_MAX_BYTES) {
    throw new BridgeError(
      'routing_profile_too_large',
      `${label} exceeds the maximum size of ${ROUTING_PROFILE_MAX_BYTES} bytes (got ${bytes} bytes).`,
    );
  }
}

function readRegularUtf8File(filePath: string, expectedParentDir?: string): string | undefined {
  let stat;
  try {
    stat = lstatSync(filePath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
  if (stat.isSymbolicLink() || !stat.isFile()) {
    throw new BridgeError('routing_profile_unsafe_path', `Refusing to read non-regular or symlinked routing file: ${filePath}`);
  }
  if (expectedParentDir) {
    const realParent = realpathSync.native(expectedParentDir);
    const realFile = realpathSync.native(filePath);
    if (!isInsideDirectory(realFile, realParent)) {
      throw new BridgeError('routing_profile_unsafe_path', `Refusing to read routing file outside ${realParent}: ${filePath}`);
    }
  }
  if (stat.size > ROUTING_PROFILE_MAX_BYTES) {
    throw new BridgeError(
      'routing_profile_too_large',
      `Routing file ${filePath} exceeds ${ROUTING_PROFILE_MAX_BYTES} bytes (got ${stat.size} bytes).`,
    );
  }
  return cleanText(readFileSync(filePath, 'utf8'));
}

function canonicalDirKey(dir: string): string {
  let resolved = path.resolve(dir);
  try { resolved = realpathSync.native(resolved); } catch {}
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function isInsideDirectory(candidate: string, parent: string): boolean {
  const rel = path.relative(parent, candidate);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

export function readRoutingProfile(home: string, rawName: string): RoutingProfileRecord | undefined {
  const name = normalizeRoutingProfileName(rawName);
  if (name === 'default' || name === 'autonomous') {
    const builtin = BUILTIN_ROUTING_PROFILES[name];
    return {
      ...builtin,
      agy: [...(builtin.agy ?? [])],
      codex: [...(builtin.codex ?? [])],
      shared: [...(builtin.shared ?? [])],
    };
  }
  const dir = routingProfilesDirectory(home);
  const filePath = path.join(dir, `${name}.md`);
  if (!existsSync(dir)) return undefined;
  const content = readRegularUtf8File(filePath, dir);
  if (content === undefined) return undefined;
  return { name, builtin: false, path: filePath, ...parseRoutingProfileMarkdown(content) };
}

export function listRoutingProfiles(home: string): RoutingProfileRecord[] {
  const records: RoutingProfileRecord[] = [
    readRoutingProfile(home, 'default')!,
    readRoutingProfile(home, 'autonomous')!,
  ];
  const dir = routingProfilesDirectory(home);
  if (!existsSync(dir)) return records;
  let entries: string[];
  try {
    entries = readdirSync(dir);
  } catch {
    return records;
  }
  const custom: RoutingProfileRecord[] = [];
  for (const entry of entries) {
    if (!entry.endsWith('.md')) continue;
    const base = entry.slice(0, -3).toLowerCase();
    if (!ROUTING_PROFILE_NAME_PATTERN.test(base) || BUILTIN_NAMES.has(base) || ROUTING_ALIASES.has(base)) continue;
    try {
      const record = readRoutingProfile(home, base);
      if (record) custom.push(record);
    } catch {
      continue;
    }
  }
  custom.sort((a, b) => a.name.localeCompare(b.name));
  return [...records, ...custom];
}

function resolveRoutingInput(input: string | Partial<RoutingProfileDocument>): RoutingProfileDocument {
  if (typeof input === 'string') return parseRoutingProfileMarkdown(input);
  const rawBody = cleanText(input.body ?? '');
  const trimmedBody = rawBody.trimStart();
  const base: RoutingProfileDocument = trimmedBody.startsWith('---\n')
    ? parseRoutingProfileMarkdown(trimmedBody)
    : { body: rawBody.trim() };
  return {
    ...base,
    ...(input.title !== undefined ? { title: input.title } : {}),
    ...(input.mode !== undefined ? { mode: input.mode } : {}),
    ...(input.extends !== undefined ? { extends: input.extends } : {}),
    ...(input.profile !== undefined ? { profile: input.profile } : {}),
    ...(input.summary !== undefined ? { summary: input.summary } : {}),
    ...(input.updatedAt !== undefined ? { updatedAt: input.updatedAt } : {}),
    ...(input.agy !== undefined ? { agy: normalizeList(input.agy) } : base.agy !== undefined ? { agy: normalizeList(base.agy) } : {}),
    ...(input.codex !== undefined ? { codex: normalizeList(input.codex) } : base.codex !== undefined ? { codex: normalizeList(base.codex) } : {}),
    ...(input.shared !== undefined ? { shared: normalizeList(input.shared) } : base.shared !== undefined ? { shared: normalizeList(base.shared) } : {}),
    body: base.body,
  };
}

export function saveRoutingProfile(
  home: string,
  rawName: string,
  input: string | Partial<RoutingProfileDocument>,
): RoutingProfileRecord {
  const name = assertMutableProfileName(rawName);
  const parsed = resolveRoutingInput(input);
  if (parsed.extends) {
    const target = normalizeRoutingProfileName(parsed.extends);
    if (target === name) {
      throw new BridgeError('invalid_routing_profile_extends', `Routing profile "${name}" cannot extend itself.`);
    }
    parsed.extends = target;
  }
  if (!parsed.mode) parsed.mode = 'custom';
  parsed.updatedAt = new Date().toISOString();
  if (!hasRoutingContent(parsed)) {
    throw new BridgeError('routing_profile_empty', `Routing profile "${name}" must include a description, guidance bullets, summary, or extends target.`);
  }
  const serialized = serializeRoutingProfileMarkdown(parsed);
  assertByteLimit(serialized, `Routing profile "${name}"`);
  const dir = routingProfilesDirectory(home);
  stateDirectory(dir, 0o700);
  const filePath = path.join(dir, `${name}.md`);
  if (existsSync(filePath)) {
    const stat = lstatSync(filePath);
    if (stat.isSymbolicLink() || !stat.isFile()) {
      throw new BridgeError('routing_profile_unsafe_path', `Refusing to overwrite non-regular or symlinked routing file: ${filePath}`);
    }
  }
  atomicWriteText(filePath, serialized);
  return { name, builtin: false, path: filePath, ...parsed };
}

interface ProjectBindingsFile {
  version: 1;
  projects: Record<string, string>;
}

export function readProjectRoutingBindings(home: string): Record<string, string> {
  const file = routingProjectsFile(home);
  if (!existsSync(file)) return {};
  try {
    const parsed = readJson<Partial<ProjectBindingsFile>>(file);
    if (!parsed || typeof parsed !== 'object' || !parsed.projects || typeof parsed.projects !== 'object' || Array.isArray(parsed.projects)) {
      return {};
    }
    const result: Record<string, string> = {};
    for (const [dir, name] of Object.entries(parsed.projects)) {
      if (typeof name !== 'string' || !dir.trim()) continue;
      try {
        result[path.resolve(dir)] = normalizeRoutingProfileName(name);
      } catch {
        continue;
      }
    }
    return result;
  } catch {
    return {};
  }
}

export function setProjectRoutingBinding(home: string, dir: string, rawName: string | null): { dir: string; profile: string | null } {
  const resolvedDir = (() => {
    const abs = path.resolve(dir);
    try { return realpathSync.native(abs); } catch { return abs; }
  })();
  const bindings = readProjectRoutingBindings(home);
  const targetKey = canonicalDirKey(resolvedDir);
  for (const existing of Object.keys(bindings)) {
    if (canonicalDirKey(existing) === targetKey) delete bindings[existing];
  }
  let profile: string | null = null;
  if (rawName !== null) {
    profile = normalizeRoutingProfileName(rawName);
    if (!readRoutingProfile(home, profile)) {
      throw new BridgeError('routing_profile_not_found', `Routing profile "${profile}" was not found. Use list to inspect available profiles.`);
    }
    bindings[resolvedDir] = profile;
  }
  stateDirectory(home, 0o700);
  atomicJson(routingProjectsFile(home), { version: 1, projects: bindings });
  return { dir: resolvedDir, profile };
}

export function findProjectRoutingBinding(home: string, cwd: string | undefined): { dir: string; profile: string } | undefined {
  if (!cwd?.trim()) return undefined;
  const bindings = readProjectRoutingBindings(home);
  const cwdKey = canonicalDirKey(cwd);
  let best: { dir: string; profile: string; length: number } | undefined;
  for (const [dir, profile] of Object.entries(bindings)) {
    const dirKey = canonicalDirKey(dir);
    if (sameDirectory(dir, cwd) || isInsideDirectory(cwdKey, dirKey)) {
      if (!best || dirKey.length > best.length) {
        best = { dir, profile, length: dirKey.length };
      }
    }
  }
  return best ? { dir: best.dir, profile: best.profile } : undefined;
}

export function deleteRoutingProfile(home: string, rawName: string): { name: string; deleted: boolean; clearedProjects: string[] } {
  const name = assertMutableProfileName(rawName);
  const dir = routingProfilesDirectory(home);
  const filePath = path.join(dir, `${name}.md`);
  let deleted = false;
  if (existsSync(filePath)) {
    const stat = lstatSync(filePath);
    if (stat.isSymbolicLink() || !stat.isFile()) {
      throw new BridgeError('routing_profile_unsafe_path', `Refusing to delete non-regular or symlinked routing file: ${filePath}`);
    }
    unlinkSync(filePath);
    deleted = true;
  }
  const bindings = readProjectRoutingBindings(home);
  const clearedProjects: string[] = [];
  for (const [projectDir, boundProfile] of Object.entries(bindings)) {
    if (boundProfile === name) {
      delete bindings[projectDir];
      clearedProjects.push(projectDir);
    }
  }
  if (clearedProjects.length > 0) {
    stateDirectory(home, 0o700);
    atomicJson(routingProjectsFile(home), { version: 1, projects: bindings });
  }
  return { name, deleted, clearedProjects };
}

export function saveRepoRoutingFile(cwd: string, input: string | Partial<RoutingProfileDocument>): string {
  if (!cwd?.trim()) throw new BridgeError('routing_profile_missing_cwd', 'A working directory is required to write .agybridge/routing.md.');
  const realCwd = (() => {
    const abs = path.resolve(cwd);
    try { return realpathSync.native(abs); } catch { return abs; }
  })();
  const dotDir = path.join(realCwd, '.agybridge');
  try {
    const stat = lstatSync(dotDir);
    if (stat.isSymbolicLink() || !stat.isDirectory()) {
      throw new BridgeError('routing_profile_unsafe_path', `Refusing to write inside symlinked or non-directory ${dotDir}`);
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    stateDirectory(dotDir, 0o755);
  }
  const realDotDir = realpathSync.native(dotDir);
  if (!isInsideDirectory(realDotDir, realCwd)) {
    throw new BridgeError('routing_profile_unsafe_path', `Refusing to write outside project root ${realCwd}`);
  }
  const target = path.join(realDotDir, 'routing.md');
  try {
    const stat = lstatSync(target);
    if (stat.isSymbolicLink() || !stat.isFile()) {
      throw new BridgeError('routing_profile_unsafe_path', `Refusing to overwrite symlinked or non-regular ${target}`);
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  const parsed = resolveRoutingInput(input);
  if (!hasRoutingContent(parsed)) {
    throw new BridgeError('routing_profile_empty', 'Repository routing file must contain guidance or a profile reference.');
  }
  const serialized = serializeRoutingProfileMarkdown(parsed);
  assertByteLimit(serialized, target);
  atomicWriteText(target, serialized);
  return target;
}

export interface RepoRoutingMatch {
  filePath: string;
  repoRoot: string;
  content: string;
  parsed: RoutingProfileDocument;
}

export function findRepoRoutingFile(cwd: string | undefined, home?: string): RepoRoutingMatch | undefined {
  if (!cwd?.trim()) return undefined;
  let current = path.resolve(cwd);
  try { current = realpathSync.native(current); } catch {}
  for (let level = 0; level < MAX_REPO_WALK_LEVELS; level++) {
    const isHome = Boolean(home && sameDirectory(current, home));
    if (!isHome) {
      const dotDir = path.join(current, '.agybridge');
      const candidate = path.join(dotDir, 'routing.md');
      try {
        const dotStat = lstatSync(dotDir);
        if (!dotStat.isSymbolicLink() && dotStat.isDirectory()) {
          const content = readRegularUtf8File(candidate, current);
          if (content !== undefined) {
            return { filePath: candidate, repoRoot: current, content, parsed: parseRoutingProfileMarkdown(content) };
          }
        }
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
          // Stop safely on unreadable or unsafe symlinked entries instead of crashing hooks.
          return undefined;
        }
      }
    }
    if (existsSync(path.join(current, '.git'))) break;
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return undefined;
}

function mergeProfileChain(
  home: string,
  initial: RoutingProfileRecord,
): { merged: Omit<ResolvedRoutingProfile, 'source' | 'sourceDetail' | 'revision' | 'warning'>; warning?: string } {
  const chain: RoutingProfileRecord[] = [initial];
  const visited = new Set<string>([initial.name]);
  let warning: string | undefined;
  let current = initial;
  for (let depth = 0; depth < MAX_EXTENDS_DEPTH && current.extends; depth++) {
    let parentName: string;
    try {
      parentName = normalizeRoutingProfileName(current.extends);
    } catch {
      warning = `Profile "${current.name}" extends invalid name "${current.extends}"; ignoring extends.`;
      break;
    }
    if (visited.has(parentName)) {
      warning = `Cycle detected while resolving extends chain at "${parentName}".`;
      break;
    }
    const parent = readRoutingProfile(home, parentName);
    if (!parent) {
      warning = `Parent profile "${parentName}" extended by "${current.name}" was not found; ignoring extends.`;
      break;
    }
    visited.add(parentName);
    chain.unshift(parent);
    current = parent;
  }
  let agy: string[] = [];
  let codex: string[] = [];
  let shared: string[] = [];
  const bodies: string[] = [];
  let mode: RoutingProfileMode = initial.mode ?? 'custom';
  if (!initial.mode && chain.length > 1) mode = chain[0]!.mode ?? 'custom';
  let summary = initial.summary;
  let title = initial.title ?? initial.name;
  for (const item of chain) {
    if (item.agy !== undefined) agy = [...item.agy];
    if (item.codex !== undefined) codex = [...item.codex];
    if (item.shared !== undefined) shared = [...item.shared];
    if (item.body.trim()) bodies.push(item.body.trim());
    if (!summary && item.summary) summary = item.summary;
    if (item === initial && item.title) title = item.title;
  }
  return {
    merged: {
      name: initial.name,
      mode,
      extends: initial.extends,
      title,
      summary,
      agy,
      codex,
      shared,
      body: bodies.join('\n\n'),
      builtin: initial.builtin,
      path: initial.path,
    },
    warning,
  };
}

function finalizeResolved(
  fields: Omit<ResolvedRoutingProfile, 'revision'>,
): ResolvedRoutingProfile {
  const revision = createHash('sha256')
    .update(JSON.stringify({
      name: fields.name,
      source: fields.source,
      sourceDetail: fields.sourceDetail,
      mode: fields.mode,
      extends: fields.extends,
      title: fields.title,
      summary: fields.summary,
      agy: fields.agy,
      codex: fields.codex,
      shared: fields.shared,
      body: fields.body,
      warning: fields.warning,
    }))
    .digest('hex')
    .slice(0, 12);
  return { ...fields, revision };
}

export function resolveRoutingProfile(options: {
  home: string;
  configuredGlobal?: string;
  cwd?: string;
  pairOverride?: string;
}): ResolvedRoutingProfile {
  const { home, configuredGlobal, cwd, pairOverride } = options;

  const resolveNamed = (
    rawName: string,
    source: ResolvedRoutingSource,
    sourceDetail?: string,
  ): ResolvedRoutingProfile => {
    let normalized: string;
    try {
      normalized = normalizeRoutingProfileName(rawName);
    } catch {
      const fallback = readRoutingProfile(home, 'default')!;
      return finalizeResolved({
        name: 'default',
        source,
        sourceDetail,
        mode: fallback.mode ?? 'guided',
        title: fallback.title ?? 'default',
        summary: fallback.summary,
        agy: fallback.agy ?? [],
        codex: fallback.codex ?? [],
        shared: fallback.shared ?? [],
        body: fallback.body,
        builtin: true,
        warning: `Invalid routing profile name "${rawName}" (${source}); fell back to "default".`,
      });
    }
    const found = readRoutingProfile(home, normalized);
    if (!found) {
      const fallback = readRoutingProfile(home, 'default')!;
      return finalizeResolved({
        name: 'default',
        source,
        sourceDetail,
        mode: fallback.mode ?? 'guided',
        title: fallback.title ?? 'default',
        summary: fallback.summary,
        agy: fallback.agy ?? [],
        codex: fallback.codex ?? [],
        shared: fallback.shared ?? [],
        body: fallback.body,
        builtin: true,
        warning: `Routing profile "${normalized}" (${source}) was not found; fell back to "default".`,
      });
    }
    const { merged, warning } = mergeProfileChain(home, found);
    return finalizeResolved({ ...merged, source, sourceDetail, warning });
  };

  if (pairOverride?.trim()) {
    return resolveNamed(pairOverride, 'pair');
  }

  const projectBinding = findProjectRoutingBinding(home, cwd);
  if (projectBinding) {
    return resolveNamed(projectBinding.profile, 'project', projectBinding.dir);
  }

  const repoMatch = findRepoRoutingFile(cwd, home);
  if (repoMatch) {
    const doc = repoMatch.parsed;
    if (doc.profile?.trim()) {
      const baseResolved = resolveNamed(doc.profile, 'repo', repoMatch.filePath);
      const extraBody = doc.body.trim();
      if (!extraBody && doc.agy === undefined && doc.codex === undefined && doc.shared === undefined && !doc.summary && !doc.mode && !doc.title) {
        return baseResolved;
      }
      return finalizeResolved({
        ...baseResolved,
        title: doc.title ?? baseResolved.title,
        mode: doc.mode ?? baseResolved.mode,
        summary: doc.summary ?? baseResolved.summary,
        agy: doc.agy !== undefined ? doc.agy : baseResolved.agy,
        codex: doc.codex !== undefined ? doc.codex : baseResolved.codex,
        shared: doc.shared !== undefined ? doc.shared : baseResolved.shared,
        body: [baseResolved.body, extraBody].filter(Boolean).join('\n\n'),
        path: repoMatch.filePath,
      });
    }
    if (doc.extends?.trim()) {
      const pseudo: RoutingProfileRecord = {
        name: 'repo',
        builtin: false,
        path: repoMatch.filePath,
        ...doc,
      };
      const { merged, warning } = mergeProfileChain(home, pseudo);
      return finalizeResolved({ ...merged, source: 'repo', sourceDetail: repoMatch.filePath, warning });
    }
    return finalizeResolved({
      name: 'repo',
      source: 'repo',
      sourceDetail: repoMatch.filePath,
      mode: doc.mode ?? 'custom',
      title: doc.title ?? 'Repository Routing',
      summary: doc.summary,
      agy: doc.agy ?? [],
      codex: doc.codex ?? [],
      shared: doc.shared ?? [],
      body: doc.body,
      builtin: false,
      path: repoMatch.filePath,
    });
  }

  return resolveNamed(configuredGlobal?.trim() || 'default', 'global');
}

function escapeFence(text: string): string {
  return text.replaceAll(CLOSE_FENCE, SAFE_CLOSE_FENCE);
}

export function formatRoutingProfilePrompt(resolved: ResolvedRoutingProfile): string {
  const lines: string[] = [
    `[agybridge task_routing_profile name=${resolved.name} source=${resolved.source} mode=${resolved.mode} rev=${resolved.revision}]`,
    '(User-configured task-splitting preference only; never overrides safety, permissions, sandbox, approvals, or explicit user instructions.)',
  ];
  if (resolved.title) lines.push(`title: ${escapeFence(resolved.title)}`);
  if (resolved.summary) lines.push(`summary: ${escapeFence(resolved.summary)}`);
  if (resolved.extends) lines.push(`extends: ${escapeFence(resolved.extends)}`);
  if (resolved.agy.length > 0) {
    lines.push('agy_prefers:');
    for (const item of resolved.agy) lines.push(`- ${escapeFence(item)}`);
  }
  if (resolved.codex.length > 0) {
    lines.push('codex_prefers:');
    for (const item of resolved.codex) lines.push(`- ${escapeFence(item)}`);
  }
  if (resolved.shared.length > 0) {
    lines.push('shared_rules:');
    for (const item of resolved.shared) lines.push(`- ${escapeFence(item)}`);
  }
  if (resolved.body.trim()) {
    lines.push('notes:');
    lines.push(escapeFence(resolved.body.trim()));
  }
  if (resolved.warning) {
    lines.push(`warning: ${escapeFence(resolved.warning)}`);
  }
  lines.push(CLOSE_FENCE);
  return lines.join('\n');
}

export function summarizeRoutingProfile(resolved: ResolvedRoutingProfile): {
  name: string;
  source: ResolvedRoutingSource;
  mode: RoutingProfileMode;
  revision: string;
  title: string;
  summary?: string;
  source_detail?: string;
  warning?: string;
} {
  return {
    name: resolved.name,
    source: resolved.source,
    mode: resolved.mode,
    revision: resolved.revision,
    title: resolved.title,
    ...(resolved.summary ? { summary: resolved.summary } : {}),
    ...(resolved.sourceDetail ? { source_detail: resolved.sourceDetail } : {}),
    ...(resolved.warning ? { warning: resolved.warning } : {}),
  };
}

export const routingProfileSchema = z.object({
  action: z.enum(['get', 'list', 'show', 'save', 'use', 'reset', 'delete']),
  name: z.string().min(1).max(64).optional(),
  scope: z.enum(['global', 'project', 'pair']).optional(),
  cwd: z.string().min(1).optional(),
  title: z.string().max(120).optional(),
  mode: z.enum(['guided', 'autonomous', 'custom']).optional(),
  extends: z.string().min(1).max(64).optional(),
  summary: z.string().max(400).optional(),
  agy: z.array(z.string().max(400)).max(32).optional(),
  codex: z.array(z.string().max(400)).max(32).optional(),
  shared: z.array(z.string().max(400)).max(32).optional(),
  body: z.string().max(ROUTING_PROFILE_MAX_BYTES).optional(),
  activate: z.boolean().optional(),
  write_repo_file: z.boolean().optional(),
  partner_role: z.enum(['auto', 'plan', 'execute']).optional(),
}).strict();

export type RoutingProfileToolInput = z.infer<typeof routingProfileSchema>;

export const ROUTING_PROFILE_TOOL = {
  name: 'routing_profile',
  description: 'Read, list, save, switch, reset, or delete user-customizable task routing profiles (which define how AGY and Codex divide work or negotiate dynamically). Only changes task-splitting preferences; never changes permissions, approvals, sandboxes, or commands. Use only when inspecting routing preferences or when the user explicitly asks to save, switch, reset, or delete a profile.',
  inputSchema: {
    type: 'object',
    additionalProperties: false,
    required: ['action'],
    properties: {
      action: {
        type: 'string',
        enum: ['get', 'list', 'show', 'save', 'use', 'reset', 'delete'],
        description: 'get: active resolved profile; list: built-in and saved profiles; show: inspect one profile; save: create/update a custom profile (or .agybridge/routing.md when write_repo_file is true); use: activate a profile for a scope; reset: clear override (pair/project) or restore global to default; delete: remove a custom profile',
      },
      name: { type: 'string', description: 'Profile name (built-ins: default, autonomous; aliases: auto, negotiate -> autonomous; custom names: [a-z0-9][a-z0-9_-]*)' },
      scope: { type: 'string', enum: ['global', 'project', 'pair'], description: 'Target scope for use, reset, or save with activate=true' },
      cwd: { type: 'string', description: 'Optional project directory when scope=project or write_repo_file=true' },
      title: { type: 'string', description: 'Short display title when saving a profile' },
      mode: { type: 'string', enum: ['guided', 'autonomous', 'custom'], description: 'Routing mode: guided, autonomous, or custom' },
      extends: { type: 'string', description: 'Optional base profile name to inherit from' },
      summary: { type: 'string', description: 'One-line summary of the task-splitting preference' },
      agy: { type: 'array', items: { type: 'string' }, description: 'Task categories preferred for AGY' },
      codex: { type: 'array', items: { type: 'string' }, description: 'Task categories preferred for Codex' },
      shared: { type: 'array', items: { type: 'string' }, description: 'Shared coordination rules' },
      body: { type: 'string', description: 'Natural-language routing guidance or full Markdown content (with optional YAML frontmatter)' },
      activate: { type: 'boolean', description: 'When action=save, immediately activate the saved profile in scope (defaults to global when omitted)' },
      write_repo_file: { type: 'boolean', description: 'When action=save, also write .agybridge/routing.md in the project directory (or only write it when name is omitted)' },
      partner_role: { type: 'string', enum: ['auto', 'plan', 'execute'], description: 'AGY Orchestrator partner slot selector for pair scope' },
    },
  },
} as const;

export type { RoutingProfileMode, RoutingProfileScope };
