import fs from 'fs';
import { parse as parseYaml } from 'yaml';
import { VerdictConfig, DEFAULT_CONFIG, PRWebhookContext } from '../types';

/**
 * Load .verdict.yml from the repository root.
 * Falls back to DEFAULT_CONFIG if the file is missing or malformed.
 */
export async function loadRepoConfig(context: PRWebhookContext): Promise<VerdictConfig> {
  const { owner, repo } = context.repo();
  const ref = context.payload.pull_request.head.sha;

  try {
    const response = await context.octokit.repos.getContent({
      owner,
      repo,
      path: '.verdict.yml',
      ref,
    });

    // getContent returns either a file or a directory listing
    if ('content' in response.data && response.data.type === 'file') {
      const content = Buffer.from(response.data.content, 'base64').toString('utf-8');
      const parsed = parseYaml(content) as Partial<VerdictConfig>;
      return mergeConfig(parsed);
    }
  } catch (err: unknown) {
    const error = err as { status?: number };
    if (error.status === 404) {
      context.log.info({ owner, repo }, '.verdict.yml not found, using defaults');
    } else {
      context.log.warn({ owner, repo, err }, 'Error reading .verdict.yml, using defaults');
    }
  }

  return { ...DEFAULT_CONFIG };
}

/**
 * Load CONTRIBUTING.md from the repository for context.
 */
export async function loadContributing(context: PRWebhookContext): Promise<string | null> {
  const { owner, repo } = context.repo();
  const ref = context.payload.pull_request.base.sha;

  const candidates = ['CONTRIBUTING.md', 'contributing.md', '.github/CONTRIBUTING.md'];

  for (const path of candidates) {
    try {
      const response = await context.octokit.repos.getContent({
        owner,
        repo,
        path,
        ref,
      });

      if ('content' in response.data && response.data.type === 'file') {
        return Buffer.from(response.data.content, 'base64').toString('utf-8');
      }
    } catch {
      // Try next candidate
    }
  }

  return null;
}

function mergeConfig(partial: Partial<VerdictConfig>): VerdictConfig {
  return {
    ignorePaths: partial.ignorePaths ?? DEFAULT_CONFIG.ignorePaths,
    severityFloor: partial.severityFloor ?? DEFAULT_CONFIG.severityFloor,
    commentCap: partial.commentCap ?? DEFAULT_CONFIG.commentCap,
    confidenceThreshold: partial.confidenceThreshold ?? DEFAULT_CONFIG.confidenceThreshold,
    enableSandbox: partial.enableSandbox ?? DEFAULT_CONFIG.enableSandbox,
    enableCriticPass: partial.enableCriticPass ?? DEFAULT_CONFIG.enableCriticPass,
    customRules: partial.customRules ?? DEFAULT_CONFIG.customRules,
    language: partial.language,
    framework: partial.framework,
  };
}
