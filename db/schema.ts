import { sqliteTable, text, integer, index, uniqueIndex, check } from 'drizzle-orm/sqlite-core';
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
  objectHash:text('object_hash'),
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

export const stockKlineSeries = sqliteTable('stock_kline_series', {
  id:text('id').primaryKey(),listingId:text('listing_id').notNull(),interval:text('interval').notNull(),
  generation:integer('generation').notNull().default(1),cursor:integer('cursor').notNull().default(0),head:text('head').notNull(),
  leaseOwner:text('lease_owner'),epoch:text('epoch'),leaseUntil:integer('lease_until').notNull().default(0),lastBatch:integer('last_batch').notNull().default(0),
  writeTag:text('write_tag').notNull().default(''),
},table=>[index('stock_kline_lease').on(table.leaseUntil)]);
export const stockKlineViews = sqliteTable('stock_kline_views', {
  id:text('id').primaryKey(),sessionHash:text('session_hash').notNull(),clientId:text('client_id').notNull(),seriesId:text('series_id').notNull(),expiresAt:integer('expires_at').notNull(),
},table=>[uniqueIndex('stock_kline_view_session').on(table.sessionHash,table.clientId),index('stock_kline_view_expiry').on(table.expiresAt,table.seriesId)]);
export const stockKlineTasks = sqliteTable('stock_kline_tasks', {
  id:text('id').primaryKey(),seriesId:text('series_id').notNull(),requestKey:text('request_key').notNull().unique(),kind:text('kind').notNull(),
  before:text('before'),from:text('from_at'),through:text('through_at'),page:integer('page').notNull().default(0),complete:integer('complete').notNull().default(0),
  basis:text('basis'),
  stagedContext:text('staged_context'),
  restarts:integer('restarts').notNull().default(0),
  completedAt:integer('completed_at'),
},table=>[index('stock_kline_task_series').on(table.seriesId,table.complete),index('stock_kline_task_retention').on(table.complete,table.completedAt)]);
export const stockKlineBlocks = sqliteTable('stock_kline_blocks', {
  id:text('id').primaryKey(),seriesId:text('series_id').notNull(),generation:integer('generation').notNull(),blockId:text('block_id').notNull(),
  objectKey:text('object_key').notNull(),hash:text('hash').notNull(),start:text('start').notNull(),end:text('end').notNull(),count:integer('count').notNull(),
},table=>[index('stock_kline_block_range').on(table.seriesId,table.generation,table.start)]);
export const stockKlinePages = sqliteTable('stock_kline_pages', {
  id:text('id').primaryKey(),taskId:text('task_id').notNull(),page:integer('page').notNull(),objectKey:text('object_key').notNull(),hash:text('hash').notNull(),
},table=>[index('stock_kline_page_order').on(table.taskId,table.page)]);
export const stockKlineObjects = sqliteTable('stock_kline_objects', {
  key:text('object_key').primaryKey(),hash:text('hash').notNull(),size:integer('size').notNull(),
  createdAt:integer('created_at').notNull(),touchedAt:integer('touched_at').notNull(),writeUntil:integer('write_until').notNull(),
  deleteToken:text('delete_token'),deleteAt:integer('delete_at'),
},table=>[index('stock_kline_object_retention').on(table.deleteToken,table.touchedAt,table.writeUntil)]);
export const stockKlineChanges = sqliteTable('stock_kline_changes', {
  id:text('id').primaryKey(),seriesId:text('series_id').notNull(),cursor:integer('cursor').notNull(),payload:text('payload').notNull(),
},table=>[index('stock_kline_change_cursor').on(table.seriesId,table.cursor)]);
export const stockKlineReceipts = sqliteTable('stock_kline_receipts', {
  id:text('id').primaryKey(),seriesId:text('series_id').notNull(),epoch:text('epoch').notNull(),batch:integer('batch').notNull(),hash:text('hash').notNull(),cursor:integer('cursor').notNull(),
  result:text('result'),
},table=>[index('stock_kline_receipt_batch').on(table.seriesId,table.epoch,table.batch)]);
