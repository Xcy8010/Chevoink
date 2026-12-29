import type { Prisma } from '@prisma/client'

// The full run projection resolves these relations even for an empty set
// of pending cards. Call inside a pg_temp-only transaction rolled back by the test.
export async function inkAdminRelations(tx: Prisma.TransactionClient) {
  await tx.$executeRaw`CREATE TEMP TABLE users (
    id text PRIMARY KEY,nickname text,email text,phone text,created_at timestamp,last_active_at timestamp,
    role text DEFAULT 'user',is_super_admin boolean DEFAULT false,banned_at timestamp
  ) ON COMMIT DROP`
  await tx.$executeRaw`CREATE TYPE pg_temp."MembershipPlan" AS ENUM ('free','plus','pro69','pro149','pro299','ultra')`
  await tx.$executeRaw`CREATE TEMP TABLE credit_system_settings (
    id text, formal_membership_at timestamp, public_beta_enabled boolean, daily_allowance_milli int, globally_paused boolean
  ) ON COMMIT DROP`
  await tx.$executeRaw`INSERT INTO credit_system_settings VALUES ('global',NULL,true,450000,false)`
  await tx.$executeRaw`CREATE TEMP TABLE credit_accounts (
    user_id text PRIMARY KEY,membership_plan "MembershipPlan",subscription_started_at timestamp,subscription_ends_at timestamp,
    pending_subscription_ends_at timestamp,pending_membership_plan "MembershipPlan",period_ends_at timestamp,
    free_daily_withheld boolean,suspended_at timestamp,daily_allowance_milli int,daily_used_milli int,
    bonus_balance_milli int DEFAULT 999999,pack_balance_milli int DEFAULT 999999,agent_credit_reset_cards_enabled boolean DEFAULT false
  ) ON COMMIT DROP`
  await tx.$executeRaw`CREATE TEMP TABLE credit_reset_cards (
    user_id text,id text,use_key text,used_at timestamp,expires_at timestamp,granted_at timestamp
  ) ON COMMIT DROP`
  await tx.$executeRaw`CREATE TEMP TABLE tester_entitlements (user_id text,enabled boolean,expires_at timestamp) ON COMMIT DROP`
  await tx.$executeRaw`CREATE TEMP TABLE agent_personalizations (user_id text,tool_rules jsonb) ON COMMIT DROP`
  await tx.$executeRaw`CREATE TEMP TABLE novels (
    author_id text,id text,title text,display_title text,cover_asset_id text,status text,visibility text,updated_at timestamp
  ) ON COMMIT DROP`
  await tx.$executeRaw`CREATE TEMP TABLE ink_assistant_drawings (
    owner text,request_id uuid,operation_id text,asset_id uuid,pixels bytea,dismissed boolean
  ) ON COMMIT DROP`
  await tx.$executeRaw`CREATE TEMP TABLE membership_windows (
    user_id text, plan "MembershipPlan", allowance_milli int, used_milli int, started_at timestamp,
    ends_at timestamp, cycle_started_at timestamp, closed_at timestamp
  ) ON COMMIT DROP`
}
