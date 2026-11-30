import knex, { Knex } from 'knex';
import path from 'path';
import {
  PullRequestInfo,
  Finding,
  PRRecord,
  ReviewRunRecord,
  FindingRecord,
} from '../types';
import { getConfig } from '../config';

// ─── Database connection singleton ───

let _db: Knex | null = null;

export function getDb(): Knex {
  if (!_db) {
    const config = getConfig();

    if (config.databaseDriver === 'sqlite') {
      _db = knex({
        client: 'better-sqlite3',
        connection: {
          filename: config.databaseUrl,
        },
        useNullAsDefault: true,
        migrations: {
          directory: path.join(__dirname, 'migrations'),
        },
      });
    } else {
      _db = knex({
        client: 'pg',
        connection: config.databaseUrl,
        pool: { min: 2, max: 10 },
        migrations: {
          directory: path.join(__dirname, 'migrations'),
        },
      });
    }
  }

  return _db;
}

/**
 * Run migrations to set up / update the schema.
 */
export async function runMigrations(): Promise<void> {
  const db = getDb();
  await db.migrate.latest();
}

// ─── PR operations ───

export async function upsertPR(pr: PullRequestInfo): Promise<number> {
  const db = getDb();
  const now = new Date().toISOString();

  const existing = await db('prs')
    .where({ owner: pr.owner, repo: pr.repo, number: pr.number })
    .first();

  if (existing) {
    await db('prs').where({ id: existing.id }).update({
      title: pr.title,
      author: pr.author,
      updated_at: now,
    });
    return existing.id;
  }

  const [inserted] = await db('prs')
    .insert({
      owner: pr.owner,
      repo: pr.repo,
      number: pr.number,
      title: pr.title,
      author: pr.author,
      created_at: now,
      updated_at: now,
    })
    .returning('id');

  return typeof inserted === 'number' ? inserted : inserted.id;
}

// ─── Review run operations ───

export async function createReviewRun(prId: number, headSha: string): Promise<number> {
  const db = getDb();

  const [inserted] = await db('review_runs')
    .insert({
      pr_id: prId,
      head_sha: headSha,
      status: 'queued',
      verdict: null,
      summary: null,
      finding_count: 0,
      duration_ms: null,
      input_tokens: 0,
      output_tokens: 0,
      created_at: new Date().toISOString(),
      completed_at: null,
    })
    .returning('id');

  return typeof inserted === 'number' ? inserted : inserted.id;
}

export async function updateReviewRun(
  runId: number,
  data: Partial<ReviewRunRecord>,
): Promise<void> {
  const db = getDb();
  await db('review_runs').where({ id: runId }).update(data);
}

/**
 * Check if a review for this SHA already exists (idempotency).
 */
export async function reviewExistsForSha(
  owner: string,
  repo: string,
  prNumber: number,
  headSha: string,
): Promise<boolean> {
  const db = getDb();

  const pr = await db('prs')
    .where({ owner, repo, number: prNumber })
    .first();

  if (!pr) return false;

  const run = await db('review_runs')
    .where({ pr_id: pr.id, head_sha: headSha })
    .whereIn('status', ['completed', 'running'])
    .first();

  return !!run;
}

// ─── Finding operations ───

export async function storeFindingsInDb(
  runId: number,
  findings: Finding[],
): Promise<void> {
  const db = getDb();
  const now = new Date().toISOString();

  const records = findings.map((f) => ({
    review_run_id: runId,
    file: f.file,
    line: f.line,
    severity: f.severity,
    category: f.category,
    confidence: f.confidence,
    message: f.message,
    evidence: f.evidence,
    evidence_source: f.evidenceSource,
    feedback: null,
    created_at: now,
  }));

  await db.batchInsert('findings', records, 50);
}

/**
 * Phase 9: Record feedback on a finding.
 */
export async function recordFeedback(
  findingId: number,
  feedback: 'resolved' | 'dismissed' | 'downvoted',
): Promise<void> {
  const db = getDb();
  await db('findings').where({ id: findingId }).update({ feedback });
}

/**
 * Phase 9: Get historical feedback for a category to adjust confidence.
 */
export async function getFeedbackStats(
  owner: string,
  repo: string,
  category: string,
): Promise<{ total: number; dismissed: number; downvoted: number; resolved: number }> {
  const db = getDb();

  const stats = await db('findings')
    .join('review_runs', 'findings.review_run_id', 'review_runs.id')
    .join('prs', 'review_runs.pr_id', 'prs.id')
    .where({ 'prs.owner': owner, 'prs.repo': repo, 'findings.category': category })
    .whereNotNull('findings.feedback')
    .select('findings.feedback')
    .count('* as count')
    .groupBy('findings.feedback');

  const result = { total: 0, dismissed: 0, downvoted: 0, resolved: 0 };

  for (const row of stats) {
    const count = Number(row.count);
    result.total += count;
    if (row.feedback === 'dismissed') result.dismissed = count;
    if (row.feedback === 'downvoted') result.downvoted = count;
    if (row.feedback === 'resolved') result.resolved = count;
  }

  return result;
}

/**
 * Close the database connection.
 */
export async function closeDb(): Promise<void> {
  if (_db) {
    await _db.destroy();
    _db = null;
  }
}
