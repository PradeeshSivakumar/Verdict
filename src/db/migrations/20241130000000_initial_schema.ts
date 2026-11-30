import { Knex } from 'knex';

/**
 * Phase 4: Initial database schema.
 *
 * Tables:
 *  - prs: Pull request records
 *  - review_runs: Each review attempt (one per SHA)
 *  - findings: Individual findings from each review
 */
export async function up(knex: Knex): Promise<void> {
  // ─── PRs table ───
  await knex.schema.createTable('prs', (table) => {
    table.increments('id').primary();
    table.string('owner').notNullable();
    table.string('repo').notNullable();
    table.integer('number').notNullable();
    table.string('title').notNullable();
    table.string('author').notNullable();
    table.timestamp('created_at').notNullable();
    table.timestamp('updated_at').notNullable();

    table.unique(['owner', 'repo', 'number']);
    table.index(['owner', 'repo']);
  });

  // ─── Review runs table ───
  await knex.schema.createTable('review_runs', (table) => {
    table.increments('id').primary();
    table.integer('pr_id').notNullable().references('id').inTable('prs').onDelete('CASCADE');
    table.string('head_sha', 40).notNullable();
    table.enum('status', ['queued', 'running', 'completed', 'failed', 'cancelled']).notNullable().defaultTo('queued');
    table.enum('verdict', ['lgtm', 'comments']).nullable();
    table.text('summary').nullable();
    table.integer('finding_count').notNullable().defaultTo(0);
    table.integer('duration_ms').nullable();
    table.integer('input_tokens').notNullable().defaultTo(0);
    table.integer('output_tokens').notNullable().defaultTo(0);
    table.timestamp('created_at').notNullable();
    table.timestamp('completed_at').nullable();

    table.index(['pr_id', 'head_sha']);
    table.index('status');
  });

  // ─── Findings table ───
  await knex.schema.createTable('findings', (table) => {
    table.increments('id').primary();
    table.integer('review_run_id').notNullable().references('id').inTable('review_runs').onDelete('CASCADE');
    table.string('file').notNullable();
    table.integer('line').notNullable();
    table.enum('severity', ['info', 'warning', 'error']).notNullable();
    table.string('category').notNullable();
    table.float('confidence').notNullable();
    table.text('message').notNullable();
    table.text('evidence').notNullable();
    table.string('evidence_source').notNullable();
    table.enum('feedback', ['resolved', 'dismissed', 'downvoted']).nullable();
    table.timestamp('created_at').notNullable();

    table.index('review_run_id');
    table.index(['category', 'feedback']);
  });
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.dropTableIfExists('findings');
  await knex.schema.dropTableIfExists('review_runs');
  await knex.schema.dropTableIfExists('prs');
}
