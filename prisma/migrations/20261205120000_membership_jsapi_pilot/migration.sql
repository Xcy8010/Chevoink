-- PostgreSQL requires the enum value to be committed before using it in the predicate.
BEGIN;
ALTER TYPE "MembershipProduct" ADD VALUE 'wechat_jsapi_test';
COMMIT;

BEGIN;
CREATE UNIQUE INDEX "membership_orders_one_paid_wechat_jsapi_test" ON "membership_orders"("user_id")
  WHERE "product_id" = 'wechat_jsapi_test' AND "status" = 'paid';
COMMIT;
