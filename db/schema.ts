import { sqliteTable, text, integer, index, check } from 'drizzle-orm/sqlite-core';
import {sql} from 'drizzle-orm';

export const sources = sqliteTable('sources', {
  hash:text('hash').primaryKey(), name:text('name').notNull(), size:integer('size').notNull(),
  objectKey:text('object_key').notNull(), uploadedAt:text('uploaded_at').notNull(),
});
export const jobs = sqliteTable('jobs', {
  id:text('id').primaryKey(), idempotencyKey:text('idempotency_key').notNull().unique(),
  status:text('status').notNull(), stage:text('stage').notNull(), sourceHashes:text('source_hashes').notNull(),
  createdAt:text('created_at').notNull(), updatedAt:text('updated_at').notNull(),
  errorCode:text('error_code'), errorMessage:text('error_message'), snapshotId:text('snapshot_id'),
  connectionEpoch:text('connection_epoch'),
});
export const snapshots = sqliteTable('snapshots', {
  id:text('id').primaryKey(), objectKey:text('object_key').notNull(),
  asOf:text('as_of').notNull(), version:text('version').notNull(),
  createdAt:text('created_at').notNull(), sourceHashes:text('source_hashes').notNull(),
  archiveKey:text('archive_key'),archiveHash:text('archive_hash'),
  viewKey:text('view_key'),viewHash:text('view_hash'),periodStart:text('period_start'),
});
export const state = sqliteTable('app_state', {
  key:text('key').primaryKey(), value:text('value').notNull(),
});
export const audit = sqliteTable('audit', {
  id:text('id').primaryKey(), action:text('action').notNull(), actor:text('actor').notNull(),
  objectId:text('object_id'), at:text('at').notNull(),
});
export const syncJobs = sqliteTable('sync_jobs', {
  id:text('id').primaryKey(),activeSlot:text('active_slot').unique(),status:text('status').notNull(),
  stage:text('stage').notNull(),reference:text('reference'),attempts:integer('attempts').notNull(),
  nextAttemptAt:integer('next_attempt_at').notNull(),leaseUntil:integer('lease_until').notNull(),leaseToken:text('lease_token'),
  epoch:text('epoch').notNull(),fromDate:text('from_date').notNull(),toDate:text('to_date').notNull(),
  createdAt:text('created_at').notNull(),updatedAt:text('updated_at').notNull(),
  errorCode:text('error_code'),errorMessage:text('error_message'),importJobId:text('import_job_id'),
});

export const accessBootstrap = sqliteTable('access_bootstrap', {
  id: integer('id').primaryKey(), claim: text('claim').notNull(),
}, table => [check('access_bootstrap_singleton', sql`${table.id}=1`)]);
export const accessConfig = sqliteTable('access_config', {
  id: integer('id').primaryKey(), ownerId: text('owner_id').notNull(),
  passwordHash: text('password_hash').notNull(), answerHash: text('answer_hash').notNull(),
  question: text('question').notNull(), version: text('version').notNull(),
}, table => [check('access_config_singleton', sql`${table.id}=1`)]);
export const accessSessions = sqliteTable('access_sessions', {
  tokenHash: text('token_hash').primaryKey(), actor: text('actor').notNull(),
  version: text('version').notNull(), createdAt: integer('created_at').notNull(), lastActiveAt: integer('last_active_at').notNull(),
}, table => [index('access_sessions_actor').on(table.actor)]);
export const accessAttempts = sqliteTable('access_attempts', {
  key: text('key').primaryKey(), bucket: integer('bucket').notNull(), attempts: integer('attempts').notNull(),
});
