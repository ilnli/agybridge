import { readFileSync } from 'node:fs';
import { loadBridgeConfig, writeConfiguration } from '../../config/configuration.js';
import {
  deleteRoutingProfile,
  listRoutingProfiles,
  normalizeRoutingProfileName,
  readProjectRoutingBindings,
  readRoutingProfile,
  resolveRoutingProfile,
  saveRepoRoutingFile,
  saveRoutingProfile,
  setProjectRoutingBinding,
  summarizeRoutingProfile,
  type RoutingProfileMode,
  type RoutingProfileScope,
} from '../../config/routing-profiles.js';
import { brokerCall } from '../../ipc/ipc.js';
import { BridgeError } from '../../shared/errors.js';

interface ParsedRoutingArgs {
  action: 'get' | 'list' | 'show' | 'use' | 'save' | 'reset' | 'delete';
  positionals: string[];
  scope?: RoutingProfileScope;
  projectDir?: string;
  pairId?: string;
  peerId?: string;
  sessionId?: string;
  repo: boolean;
  use: boolean;
  json: boolean;
  title?: string;
  summary?: string;
  mode?: RoutingProfileMode;
  extends?: string;
  agy: string[];
  codex: string[];
  shared: string[];
  text?: string;
  file?: string;
}

function parseRoutingArgs(args: string[]): ParsedRoutingArgs {
  const result: ParsedRoutingArgs = {
    action: 'get',
    positionals: [],
    repo: false,
    use: false,
    json: false,
    agy: [],
    codex: [],
    shared: [],
  };
  let index = 0;
  const first = args[0];
  if (first && !first.startsWith('-')) {
    if (['get', 'status', 'list', 'show', 'use', 'save', 'reset', 'delete'].includes(first)) {
      result.action = first === 'status' ? 'get' : (first as ParsedRoutingArgs['action']);
      index = 1;
    } else {
      throw new BridgeError('invalid_arguments', `未知 routing 子命令：${first}。可用：list、show、use、save、reset、delete。`);
    }
  }
  const needValue = (flag: string): string => {
    const val = args[++index];
    if (val === undefined) throw new BridgeError('invalid_arguments', `${flag} 需要一个参数值。`);
    return val;
  };
  for (; index < args.length; index++) {
    const arg = args[index]!;
    if (arg === '--json') { result.json = true; continue; }
    if (arg === '--global') { result.scope = 'global'; continue; }
    if (arg === '--use') { result.use = true; continue; }
    if (arg === '--repo') { result.repo = true; continue; }
    if (arg === '--project') {
      result.scope = 'project';
      const next = args[index + 1];
      if (next !== undefined && !next.startsWith('-')) {
        result.projectDir = next;
        index++;
      }
      continue;
    }
    if (arg === '--pair') { result.scope = 'pair'; result.pairId = needValue(arg); continue; }
    if (arg === '--member') { result.scope = 'pair'; result.peerId = needValue(arg); continue; }
    if (arg === '--session') { result.scope = 'pair'; result.sessionId = needValue(arg); continue; }
    if (arg === '--title') { result.title = needValue(arg); continue; }
    if (arg === '--summary') { result.summary = needValue(arg); continue; }
    if (arg === '--mode') {
      const mode = needValue(arg).toLowerCase();
      if (mode !== 'guided' && mode !== 'autonomous' && mode !== 'custom') {
        throw new BridgeError('invalid_arguments', `--mode 必须是 guided、autonomous 或 custom（收到 ${mode}）。`);
      }
      result.mode = mode;
      continue;
    }
    if (arg === '--extends') { result.extends = needValue(arg); continue; }
    if (arg === '--agy') { result.agy.push(needValue(arg)); continue; }
    if (arg === '--codex') { result.codex.push(needValue(arg)); continue; }
    if (arg === '--shared') { result.shared.push(needValue(arg)); continue; }
    if (arg === '--text') { result.text = needValue(arg); continue; }
    if (arg === '--file') { result.file = needValue(arg); continue; }
    if (arg.startsWith('-')) throw new BridgeError('invalid_arguments', `无法识别的选项：${arg}`);
    result.positionals.push(arg);
  }
  return result;
}

async function notifyReload(home: string): Promise<boolean> {
  try {
    await brokerCall('reload', {}, { home, start: false, mutation: true, timeout: 2000 });
    return true;
  } catch {
    return false;
  }
}

export async function routingCommand(home: string, args: string[], cwd = process.cwd()): Promise<Record<string, unknown>> {
  const parsed = parseRoutingArgs(args);
  const projectDir = parsed.projectDir ?? cwd;
  const selector = {
    ...(parsed.pairId ? { pair_id: parsed.pairId } : {}),
    ...(parsed.peerId ? { peer_id: parsed.peerId } : {}),
    ...(parsed.sessionId ? { session_id: parsed.sessionId } : {}),
  };
  const hasPairTarget = Object.keys(selector).length > 0;
  const config = loadBridgeConfig(home);
  const localActive = () => summarizeRoutingProfile(resolveRoutingProfile({
    home,
    configuredGlobal: config.routingProfile,
    cwd: projectDir,
  }));

  if (parsed.action === 'get') {
    if (hasPairTarget) {
      return await brokerCall<Record<string, unknown>>('routing.admin', { ...selector, input: { action: 'get', cwd: projectDir } }, { home, start: false, timeout: 5000 });
    }
    const resolved = resolveRoutingProfile({ home, configuredGlobal: config.routingProfile, cwd: projectDir });
    return {
      action: 'get',
      active: {
        ...summarizeRoutingProfile(resolved),
        agy: resolved.agy,
        codex: resolved.codex,
        shared: resolved.shared,
        body: resolved.body,
        ...(resolved.extends ? { extends: resolved.extends } : {}),
      },
      global_configured: config.routingProfile,
    };
  }

  if (parsed.action === 'list') {
    if (parsed.positionals.length) throw new BridgeError('invalid_arguments', '用法：agybridge routing list [--project <dir>] [--json]');
    const active = hasPairTarget
      ? (await brokerCall<{ active: Record<string, unknown> }>('routing.admin', { ...selector, input: { action: 'get', cwd: projectDir } }, { home, start: false, timeout: 5000 })).active
      : localActive();
    return {
      action: 'list',
      active,
      global_configured: config.routingProfile,
      profiles: listRoutingProfiles(home).map(p => ({
        name: p.name,
        title: p.title ?? p.name,
        mode: p.mode ?? 'custom',
        builtin: p.builtin,
        ...(p.extends ? { extends: p.extends } : {}),
        ...(p.summary ? { summary: p.summary } : {}),
        ...(p.path ? { path: p.path } : {}),
      })),
      projects: readProjectRoutingBindings(home),
    };
  }

  if (parsed.action === 'show') {
    if (parsed.positionals.length > 1) throw new BridgeError('invalid_arguments', '用法：agybridge routing show [name] [--json]');
    const targetName = parsed.positionals[0] ?? resolveRoutingProfile({ home, configuredGlobal: config.routingProfile, cwd: projectDir }).name;
    const found = readRoutingProfile(home, targetName);
    if (!found) throw new BridgeError('routing_profile_not_found', `未找到路由配置 "${targetName}"。`);
    return { action: 'show', profile: found, active: localActive() };
  }

  if (parsed.action === 'use') {
    const name = parsed.positionals[0];
    if (!name || parsed.positionals.length !== 1) throw new BridgeError('invalid_arguments', '用法：agybridge routing use <name> [--global | --project [dir] | --pair/--member/--session <id>]');
    const normalized = normalizeRoutingProfileName(name);
    if (!readRoutingProfile(home, normalized)) {
      throw new BridgeError('routing_profile_not_found', `未找到路由配置 "${normalized}"。用 agybridge routing list 查看可用配置。`);
    }
    const scope: RoutingProfileScope = parsed.scope ?? 'global';
    if (scope === 'pair') {
      if (!hasPairTarget) throw new BridgeError('invalid_arguments', '在终端切换当前配对覆盖需要指定 --pair、--member 或 --session。');
      return { action: 'use', ...await brokerCall<Record<string, unknown>>('routing.admin', { ...selector, input: { action: 'use', name: normalized, scope: 'pair' } }, { home, start: false, mutation: true, timeout: 5000 }) };
    }
    if (scope === 'project') {
      const binding = setProjectRoutingBinding(home, projectDir, normalized);
      return { action: 'use', updated: true, name: normalized, scope, ...binding, active: summarizeRoutingProfile(resolveRoutingProfile({ home, configuredGlobal: config.routingProfile, cwd: projectDir })) };
    }
    const write = writeConfiguration(home, [{ key: 'collaboration.routing_profile', value: normalized }], 'terminal');
    const reloaded = await notifyReload(home);
    return {
      action: 'use',
      updated: true,
      name: normalized,
      scope: 'global',
      config_file: write.filename,
      changed: write.changed,
      reloaded,
      active: summarizeRoutingProfile(resolveRoutingProfile({ home, configuredGlobal: normalized, cwd: projectDir })),
    };
  }

  if (parsed.action === 'reset') {
    if (parsed.positionals.length) throw new BridgeError('invalid_arguments', '用法：agybridge routing reset [--global | --project [dir] | --pair/--member/--session <id>]');
    const scope: RoutingProfileScope = parsed.scope ?? 'global';
    if (scope === 'pair') {
      if (!hasPairTarget) throw new BridgeError('invalid_arguments', '在终端重置配对覆盖需要指定 --pair、--member 或 --session。');
      return { action: 'reset', ...await brokerCall<Record<string, unknown>>('routing.admin', { ...selector, input: { action: 'reset', scope: 'pair' } }, { home, start: false, mutation: true, timeout: 5000 }) };
    }
    if (scope === 'project') {
      const binding = setProjectRoutingBinding(home, projectDir, null);
      return { action: 'reset', reset: true, scope, ...binding, active: localActive() };
    }
    const write = writeConfiguration(home, [{ key: 'collaboration.routing_profile', value: 'default' }], 'terminal');
    const reloaded = await notifyReload(home);
    return {
      action: 'reset',
      reset: true,
      scope: 'global',
      config_file: write.filename,
      changed: write.changed,
      reloaded,
      active: summarizeRoutingProfile(resolveRoutingProfile({ home, configuredGlobal: 'default', cwd: projectDir })),
    };
  }

  if (parsed.action === 'delete') {
    const name = parsed.positionals[0];
    if (!name || parsed.positionals.length !== 1) throw new BridgeError('invalid_arguments', '用法：agybridge routing delete <name>');
    const deleted = deleteRoutingProfile(home, name);
    let clearedGlobal = false;
    let reloaded = false;
    let warning: string | undefined;
    if (config.routingProfile === deleted.name) {
      try {
        writeConfiguration(home, [{ key: 'collaboration.routing_profile', value: 'default' }], 'terminal');
        clearedGlobal = true;
      } catch (error) {
        warning = error instanceof Error ? error.message : String(error);
      }
    }
    reloaded = await notifyReload(home);
    if (reloaded) {
      try {
        // Also clear matching SQLite pair/peer overrides in running broker when possible.
        await brokerCall('routing.admin', { input: { action: 'delete', name: deleted.name } }, { home, start: false, mutation: true, timeout: 2000 });
      } catch {}
    }
    return {
      action: 'delete',
      name: deleted.name,
      deleted: deleted.deleted,
      cleared_projects: deleted.clearedProjects,
      cleared_global: clearedGlobal,
      reloaded,
      ...(warning ? { warning } : {}),
      active: summarizeRoutingProfile(resolveRoutingProfile({ home, configuredGlobal: clearedGlobal ? 'default' : config.routingProfile, cwd: projectDir })),
    };
  }

  // action === 'save'
  const fileContent = parsed.file ? readFileSync(parsed.file, 'utf8') : undefined;
  const name = parsed.positionals[0];
  const trailingText = parsed.positionals.slice(1).join(' ').trim();
  const body = parsed.text ?? fileContent ?? trailingText;

  if (parsed.repo && !name) {
    const repoPath = saveRepoRoutingFile(projectDir, fileContent && !parsed.title && !parsed.summary && !parsed.mode && !parsed.extends && !parsed.agy.length && !parsed.codex.length && !parsed.shared.length && !parsed.text
      ? fileContent
      : {
        title: parsed.title,
        mode: parsed.mode,
        extends: parsed.extends,
        summary: parsed.summary,
        agy: parsed.agy.length ? parsed.agy : undefined,
        codex: parsed.codex.length ? parsed.codex : undefined,
        shared: parsed.shared.length ? parsed.shared : undefined,
        body,
      });
    return { action: 'save', saved: true, scope: 'repo', repo_path: repoPath, active: localActive() };
  }

  if (!name) throw new BridgeError('invalid_arguments', '用法：agybridge routing save <name> [描述] [--file <path>] [--title ...] [--agy ...] [--codex ...] [--shared ...] [--mode ...] [--extends ...] [--repo] [--use]');
  const useRawMarkdown = Boolean(fileContent && !parsed.title && !parsed.summary && !parsed.mode && !parsed.extends && !parsed.agy.length && !parsed.codex.length && !parsed.shared.length && !parsed.text && !trailingText);
  const saved = saveRoutingProfile(home, name, useRawMarkdown ? fileContent! : {
    title: parsed.title,
    mode: parsed.mode,
    extends: parsed.extends,
    summary: parsed.summary,
    agy: parsed.agy.length ? parsed.agy : undefined,
    codex: parsed.codex.length ? parsed.codex : undefined,
    shared: parsed.shared.length ? parsed.shared : undefined,
    body,
  });
  let repoPath: string | undefined;
  if (parsed.repo) {
    repoPath = saveRepoRoutingFile(projectDir, { profile: saved.name, body: '' });
  }
  let activation: Record<string, unknown> | undefined;
  let reloaded = false;
  if (parsed.use) {
    const scope: RoutingProfileScope = parsed.scope ?? 'global';
    if (scope === 'pair') {
      if (!hasPairTarget) throw new BridgeError('invalid_arguments', '--use 与 --pair/--member/--session 一起使用以指定目标配对。');
      activation = await brokerCall<Record<string, unknown>>('routing.admin', { ...selector, input: { action: 'use', name: saved.name, scope: 'pair' } }, { home, start: false, mutation: true, timeout: 5000 });
    } else if (scope === 'project') {
      activation = { scope, ...setProjectRoutingBinding(home, projectDir, saved.name) };
    } else {
      const write = writeConfiguration(home, [{ key: 'collaboration.routing_profile', value: saved.name }], 'terminal');
      reloaded = await notifyReload(home);
      activation = { scope: 'global', config_file: write.filename, changed: write.changed, reloaded };
    }
  } else {
    reloaded = await notifyReload(home);
  }
  const activeGlobal = parsed.use && (parsed.scope ?? 'global') === 'global' ? saved.name : config.routingProfile;
  return {
    action: 'save',
    saved: true,
    profile: saved,
    ...(repoPath ? { repo_path: repoPath } : {}),
    ...(activation ? { activation } : {}),
    reloaded,
    active: summarizeRoutingProfile(resolveRoutingProfile({ home, configuredGlobal: activeGlobal, cwd: projectDir })),
  };
}

export function formatRoutingCommandResult(result: Record<string, unknown>): string {
  const action = result.action;
  const active = result.active as { name?: string; source?: string; mode?: string; revision?: string; summary?: string; agy?: string[]; codex?: string[]; shared?: string[]; body?: string; warning?: string; source_detail?: string } | undefined;
  if (action === 'list') {
    const profiles = (result.profiles ?? []) as { name: string; title: string; mode: string; builtin: boolean; summary?: string; path?: string }[];
    const projects = (result.projects ?? {}) as Record<string, string>;
    const lines = [
      `当前生效：${active?.name ?? 'default'}（来源：${active?.source ?? 'global'} · 模式：${active?.mode ?? 'guided'} · rev ${active?.revision ?? ''}）`,
      '',
      '可用路由配置：',
      ...profiles.map(p => `${p.name === active?.name ? '*' : ' '} ${p.name} [${p.mode}${p.builtin ? '/builtin' : ''}]${p.summary ? ' - ' + p.summary : ''}`),
    ];
    const projectEntries = Object.entries(projects);
    if (projectEntries.length) {
      lines.push('', '项目绑定：', ...projectEntries.map(([dir, profile]) => `  ${dir} -> ${profile}`));
    }
    return lines.join('\n') + '\n';
  }
  if (action === 'show') {
    const p = result.profile as { name: string; title?: string; mode?: string; extends?: string; summary?: string; agy?: string[]; codex?: string[]; shared?: string[]; body?: string; path?: string; builtin?: boolean };
    const lines = [`路由配置：${p.name}${p.title ? ' (' + p.title + ')' : ''} [${p.mode ?? 'custom'}${p.builtin ? '/builtin' : ''}]`];
    if (p.extends) lines.push(`继承：${p.extends}`);
    if (p.path) lines.push(`文件：${p.path}`);
    if (p.summary) lines.push(`摘要：${p.summary}`);
    if (p.agy?.length) lines.push('AGY 偏好：', ...p.agy.map(item => `  - ${item}`));
    if (p.codex?.length) lines.push('Codex 偏好：', ...p.codex.map(item => `  - ${item}`));
    if (p.shared?.length) lines.push('共用规则：', ...p.shared.map(item => `  - ${item}`));
    if (p.body?.trim()) lines.push('', p.body.trim());
    return lines.join('\n') + '\n';
  }
  if (action === 'save') {
    const profile = result.profile as { name?: string; path?: string } | undefined;
    const lines = [
      profile
        ? `已保存路由配置 ${profile.name}${profile.path ? ' -> ' + profile.path : ''}。`
        : `已写入仓库路由文件：${String(result.repo_path)}。`,
    ];
    if (profile && result.repo_path) lines.push(`仓库路由引用：${String(result.repo_path)}`);
    if (result.activation) lines.push(`已启用（当前生效：${active?.name ?? ''} · ${active?.source ?? ''}）。`);
    else if (profile?.name) lines.push(`启用命令：agybridge routing use ${profile.name} [--global | --project | --pair <id>]`);
    return lines.join('\n') + '\n';
  }
  if (action === 'use') {
    return `已切换路由配置为 ${String(result.name)}（作用域：${String(result.scope)}；当前生效：${active?.name ?? ''} · ${active?.source ?? ''} · rev ${active?.revision ?? ''}）。\n`;
  }
  if (action === 'reset') {
    return `已重置路由配置（作用域：${String(result.scope)}；当前生效：${active?.name ?? ''} · ${active?.source ?? ''} · rev ${active?.revision ?? ''}）。\n`;
  }
  if (action === 'delete') {
    const cleared = (result.cleared_projects ?? []) as string[];
    const lines = [
      result.deleted ? `已删除路由配置 ${String(result.name)}。` : `未找到自定义路由配置 ${String(result.name)}。`,
    ];
    if (cleared.length) lines.push(`已清理项目绑定：${cleared.join('、')}`);
    if (result.cleared_global) lines.push('已将全局配置恢复为 default。');
    if (result.warning) lines.push(`提示：${String(result.warning)}`);
    return lines.join('\n') + '\n';
  }
  const lines = [
    `当前路由配置：${active?.name ?? 'default'}（来源：${active?.source ?? 'global'} · 模式：${active?.mode ?? 'guided'} · rev ${active?.revision ?? ''}）`,
  ];
  if (active?.source_detail) lines.push(`来源路径：${active.source_detail}`);
  if (active?.summary) lines.push(`摘要：${active.summary}`);
  if (active?.agy?.length) lines.push('AGY 偏好：', ...active.agy.map(item => `  - ${item}`));
  if (active?.codex?.length) lines.push('Codex 偏好：', ...active.codex.map(item => `  - ${item}`));
  if (active?.shared?.length) lines.push('共用规则：', ...active.shared.map(item => `  - ${item}`));
  if (active?.body?.trim()) lines.push('', active.body.trim());
  if (active?.warning) lines.push(`警告：${active.warning}`);
  return lines.join('\n') + '\n';
}
