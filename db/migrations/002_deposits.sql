-- Investor deposits: money that customers/investors put with the business and earn interest on.
-- Frequencies: daily / monthly / yearly recurring deposits (SIP style) or a single lump sum.
-- Every plan has its OWN rate, its own simple/compound choice and an optional lock-in period.
-- Rate columns are annual % (p.a.). lock_in_months = 0 means no lock-in (withdraw any time).
-- Interest is always calculated from the real deposit dates (late or missed instalments are fine).

CREATE TABLE deposit_plans (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  plan_no VARCHAR(20) NULL,
  party_id INT UNSIGNED NOT NULL,
  frequency ENUM('daily','monthly','yearly','lumpsum') NOT NULL,
  installment_amount DECIMAL(14,2) NOT NULL,
  rate DECIMAL(9,4) NOT NULL,
  interest_type ENUM('simple','compound') NOT NULL DEFAULT 'compound',
  compounding ENUM('daily','monthly','yearly') NOT NULL DEFAULT 'monthly',
  start_date DATE NOT NULL,
  tenure_months INT UNSIGNED NOT NULL,
  maturity_date DATE NOT NULL,
  lock_in_months INT UNSIGNED NOT NULL DEFAULT 0,
  early_exit_rate DECIMAL(9,4) NOT NULL DEFAULT 0,
  status ENUM('active','closed','void') NOT NULL DEFAULT 'active',
  closed_on DATE NULL,
  note VARCHAR(300) NULL,
  created_by INT UNSIGNED NULL,
  created_at DATETIME NOT NULL,
  UNIQUE KEY uq_depplan_no (plan_no),
  KEY idx_depplan_party (party_id),
  KEY idx_depplan_status (status),
  CONSTRAINT fk_depplan_party FOREIGN KEY (party_id) REFERENCES parties(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Every deposit received and the final payout. Reversals are soft (reversed_at), like payments.
CREATE TABLE deposit_payments (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  receipt_no VARCHAR(20) NULL,
  plan_id INT UNSIGNED NOT NULL,
  kind ENUM('deposit','payout') NOT NULL DEFAULT 'deposit',
  paid_on DATE NOT NULL,
  amount DECIMAL(14,2) NOT NULL,
  principal_part DECIMAL(14,2) NOT NULL DEFAULT 0,
  interest_part DECIMAL(14,2) NOT NULL DEFAULT 0,
  pay_mode ENUM('cash','upi','bank','cheque','other') NOT NULL DEFAULT 'cash',
  ref_no VARCHAR(60) NULL,
  note VARCHAR(300) NULL,
  created_by INT UNSIGNED NULL,
  created_at DATETIME NOT NULL,
  reversed_at DATETIME NULL,
  reversed_by INT UNSIGNED NULL,
  reverse_reason VARCHAR(300) NULL,
  UNIQUE KEY uq_deppay_receipt (receipt_no),
  KEY idx_deppay_plan (plan_id),
  KEY idx_deppay_date (paid_on),
  CONSTRAINT fk_deppay_plan FOREIGN KEY (plan_id) REFERENCES deposit_plans(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Cash book kinds used by this module (ledger.kind is free text, no change needed):
--   deposit_in      (in)   an investor handed us money      ref_type 'dep_pay'
--   deposit_payout  (out)  we paid the investor back        ref_type 'dep_pay'
