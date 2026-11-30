-- Bitiş Tarihi for existing periods: each ends the day before the account's
-- next period starts (the range it covered until now), and each account's
-- last one a year after its start, minus a day.
ALTER TABLE "cash_account_period" ADD COLUMN "end_date" date;--> statement-breakpoint
UPDATE "cash_account_period" AS p SET "end_date" = COALESCE(
  (SELECT min(n."start_date") - 1 FROM "cash_account_period" n
    WHERE n."cash_account_id" = p."cash_account_id" AND n."start_date" > p."start_date"),
  (p."start_date" + interval '1 year' - interval '1 day')::date
);--> statement-breakpoint
ALTER TABLE "cash_account_period" ALTER COLUMN "end_date" SET NOT NULL;
