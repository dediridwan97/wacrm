-- ============================================================
-- 075_idr_default_currency
--
-- Make Indonesian Rupiah (IDR) the default deal currency for
-- this deployment (Almaz Tour). New accounts/deals default to
-- IDR and existing accounts are switched to IDR; existing deals
-- keep their own saved currency.
-- ============================================================

ALTER TABLE accounts
  ALTER COLUMN default_currency SET DEFAULT 'IDR';

UPDATE accounts SET default_currency = 'IDR';

ALTER TABLE deals
  ALTER COLUMN currency SET DEFAULT 'IDR';
