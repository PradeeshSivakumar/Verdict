import dotenv from 'dotenv';
import path from 'path';

dotenv.config();

export interface AppConfig {
  // GitHub App
  appId: string;
  privateKeyPath: string;
  webhookSecret: string;
  webhookProxyUrl?: string;

  // Claude API
  anthropicApiKey: string;

  // Redis
  redisUrl: string;

  // Database
  databaseDriver: 'sqlite' | 'postgres';
  databaseUrl: string;

  // Sandbox
  sandboxImage: string;
  sandboxCpuLimit: string;
  sandboxMemoryLimit: string;
  sandboxTimeoutSeconds: number;

  // Review settings
  confidenceThreshold: number;
  maxCommentsPerReview: number;
  enableCriticPass: boolean;
  enableSandbox: boolean;
}

function requireEnv(key: string): string {
  const value = process.env[key];
  if (!value) {
    throw new Error(`Missing required environment variable: ${key}`);
  }
  return value;
}

function optionalEnv(key: string, fallback: string): string {
  return process.env[key] || fallback;
}

export function loadConfig(): AppConfig {
  return {
    appId: requireEnv('APP_ID'),
    privateKeyPath: optionalEnv('PRIVATE_KEY_PATH', path.join(process.cwd(), 'private-key.pem')),
    webhookSecret: requireEnv('WEBHOOK_SECRET'),
    webhookProxyUrl: process.env['WEBHOOK_PROXY_URL'],

    anthropicApiKey: requireEnv('ANTHROPIC_API_KEY'),

    redisUrl: optionalEnv('REDIS_URL', 'redis://localhost:6379'),

    databaseDriver: (optionalEnv('DATABASE_DRIVER', 'sqlite') as 'sqlite' | 'postgres'),
    databaseUrl: optionalEnv('DATABASE_URL', './data/verdict.sqlite'),

    sandboxImage: optionalEnv('SANDBOX_IMAGE', 'verdict-sandbox:latest'),
    sandboxCpuLimit: optionalEnv('SANDBOX_CPU_LIMIT', '1'),
    sandboxMemoryLimit: optionalEnv('SANDBOX_MEMORY_LIMIT', '512m'),
    sandboxTimeoutSeconds: parseInt(optionalEnv('SANDBOX_TIMEOUT_SECONDS', '300'), 10),

    confidenceThreshold: parseFloat(optionalEnv('CONFIDENCE_THRESHOLD', '0.7')),
    maxCommentsPerReview: parseInt(optionalEnv('MAX_COMMENTS_PER_REVIEW', '8'), 10),
    enableCriticPass: optionalEnv('ENABLE_CRITIC_PASS', 'true') === 'true',
    enableSandbox: optionalEnv('ENABLE_SANDBOX', 'true') === 'true',
  };
}

// Lazy singleton
let _config: AppConfig | null = null;

export function getConfig(): AppConfig {
  if (!_config) {
    _config = loadConfig();
  }
  return _config;
}
