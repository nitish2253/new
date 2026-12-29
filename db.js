'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const DATA_DIR = path.join(__dirname, 'data');
const DB_PATH = path.join(DATA_DIR, 'byajkhata.sqlite');

if (!fs.existsSync(DATA_DIR)) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}

const db = new DatabaseSync(DB_PATH);
db.exec('PRAGMA journal_mode = WAL;');
db.exec('PRAGMA foreign_keys = ON;');

function initSchema() {
  db.exec(`
    CREATE TABLE IF NOT EXISTS settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS parties (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      phone TEXT DEFAULT '',
      email TEXT DEFAULT '',
      address TEXT DEFAULT '',
      city TEXT DEFAULT '',
      party_type TEXT NOT NULL DEFAULT 'both' CHECK(party_type IN ('customer', 'lender', 'both')),
      id_proof TEXT DEFAULT '',
      notes TEXT DEFAULT '',
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS loans (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      loan_code TEXT UNIQUE NOT NULL,
      party_id INTEGER NOT NULL REFERENCES parties(id) ON DELETE CASCADE,
      lender_id INTEGER DEFAULT NULL REFERENCES parties(id) ON DELETE SET NULL,
      direction TEXT NOT NULL CHECK(direction IN ('lent', 'borrowed')),
      principal REAL NOT NULL CHECK(principal > 0),
      interest_type TEXT NOT NULL CHECK(interest_type IN ('simple', 'compound')),
      rate REAL NOT NULL CHECK(rate >= 0),
      rate_unit TEXT NOT NULL CHECK(rate_unit IN ('pm', 'pa')),
      compounding TEXT NOT NULL DEFAULT 'monthly' CHECK(compounding IN ('monthly', 'quarterly', 'half_yearly', 'yearly')),
      day_count TEXT NOT NULL DEFAULT 'actual' CHECK(day_count IN ('calendar', 'actual')),
      start_date TEXT NOT NULL,
      due_date TEXT DEFAULT NULL,
      status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active', 'closed')),
      closed_date TEXT DEFAULT NULL,
      collateral TEXT DEFAULT '',
      notes TEXT DEFAULT '',
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS rate_changes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      loan_id INTEGER NOT NULL REFERENCES loans(id) ON DELETE CASCADE,
      effective_date TEXT NOT NULL,
      rate REAL NOT NULL CHECK(rate >= 0),
      rate_unit TEXT NOT NULL CHECK(rate_unit IN ('pm', 'pa')),
      notes TEXT DEFAULT '',
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS disbursements (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      loan_id INTEGER NOT NULL REFERENCES loans(id) ON DELETE CASCADE,
      date TEXT NOT NULL,
      amount REAL NOT NULL CHECK(amount > 0),
      payment_mode TEXT NOT NULL DEFAULT 'Cash',
      reference_no TEXT DEFAULT '',
      notes TEXT DEFAULT '',
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS payments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      receipt_no TEXT UNIQUE NOT NULL,
      loan_id INTEGER NOT NULL REFERENCES loans(id) ON DELETE CASCADE,
      date TEXT NOT NULL,
      total_amount REAL NOT NULL CHECK(total_amount > 0),
      interest_paid REAL NOT NULL DEFAULT 0 CHECK(interest_paid >= 0),
      principal_paid REAL NOT NULL DEFAULT 0 CHECK(principal_paid >= 0),
      payment_mode TEXT NOT NULL DEFAULT 'Cash',
      reference_no TEXT DEFAULT '',
      notes TEXT DEFAULT '',
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    );

    CREATE INDEX IF NOT EXISTS idx_loans_party ON loans(party_id);
    CREATE INDEX IF NOT EXISTS idx_loans_status ON loans(status);
    CREATE INDEX IF NOT EXISTS idx_loans_due_date ON loans(due_date);
    CREATE INDEX IF NOT EXISTS idx_rate_changes_loan ON rate_changes(loan_id, effective_date);
    CREATE INDEX IF NOT EXISTS idx_disbursements_loan ON disbursements(loan_id, date);
    CREATE INDEX IF NOT EXISTS idx_payments_loan ON payments(loan_id, date);
  `);

  const defaultSettings = {
    business_name: 'ByajKhata Finance',
    owner_name: '',
    phone: '',
    address: '',
    receipt_footer: 'Thank you for your business. Subject to mutual reconciliation.',
    default_rate_unit: 'pm',
    default_interest_type: 'simple',
    default_compounding: 'monthly',
    default_day_count: 'actual',
    reminder_days: '14'
  };

  const insertSetting = db.prepare('INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)');
  for (const [key, value] of Object.entries(defaultSettings)) {
    insertSetting.run(key, value);
  }
  // Safe migration: add lender_id column for existing databases
  const loanCols = db.prepare('PRAGMA table_info(loans)').all().map((c) => c.name);
  if (!loanCols.includes('lender_id')) {
    db.exec('ALTER TABLE loans ADD COLUMN lender_id INTEGER DEFAULT NULL;');
  }
  db.exec('CREATE INDEX IF NOT EXISTS idx_loans_lender ON loans(lender_id);');

  // Standardize all loans and defaults to days/30 (p.m.) & days/365 (p.a.)
  db.exec("UPDATE loans SET day_count = 'actual' WHERE day_count != 'actual';");
  db.exec("UPDATE settings SET value = 'actual' WHERE key = 'default_day_count';");
}

initSchema();

function getSettings() {
  const rows = db.prepare('SELECT key, value FROM settings').all();
  const obj = {};
  for (const row of rows) {
    obj[row.key] = row.value;
  }
  return obj;
}

function updateSettings(updates) {
  const stmt = db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value');
  db.exec('BEGIN IMMEDIATE;');
  try {
    for (const [key, val] of Object.entries(updates)) {
      stmt.run(String(key), String(val ?? ''));
    }
    db.exec('COMMIT;');
  } catch (err) {
    db.exec('ROLLBACK;');
    throw err;
  }
  return getSettings();
}

function nextLoanCode(direction) {
  const prefix = direction === 'lent' ? 'LN' : 'BR';
  const rows = db.prepare('SELECT loan_code FROM loans WHERE loan_code LIKE ?').all(`${prefix}-%`);
  let maxNum = 0;
  for (const row of rows) {
    const num = parseInt(row.loan_code.split('-')[1], 10);
    if (!Number.isNaN(num) && num > maxNum) maxNum = num;
  }
  return `${prefix}-${String(maxNum + 1).padStart(4, '0')}`;
}

function nextReceiptNo() {
  const rows = db.prepare('SELECT receipt_no FROM payments WHERE receipt_no LIKE ?').all('RCP-%');
  let maxNum = 0;
  for (const row of rows) {
    const num = parseInt(row.receipt_no.split('-')[1], 10);
    if (!Number.isNaN(num) && num > maxNum) maxNum = num;
  }
  return `RCP-${String(maxNum + 1).padStart(4, '0')}`;
}

function exportBackup() {
  return {
    app: 'ByajKhata',
    version: 1,
    exported_at: new Date().toISOString(),
    data: {
      settings: db.prepare('SELECT * FROM settings ORDER BY key').all(),
      parties: db.prepare('SELECT * FROM parties ORDER BY id').all(),
      loans: db.prepare('SELECT * FROM loans ORDER BY id').all(),
      rate_changes: db.prepare('SELECT * FROM rate_changes ORDER BY id').all(),
      disbursements: db.prepare('SELECT * FROM disbursements ORDER BY id').all(),
      payments: db.prepare('SELECT * FROM payments ORDER BY id').all()
    }
  };
}

function restoreBackup(payload) {
  if (!payload || typeof payload !== 'object' || !payload.data) {
    throw new Error('Invalid backup format: missing data object.');
  }
  const { settings = [], parties = [], loans = [], rate_changes = [], disbursements = [], payments = [] } = payload.data;
  if (!Array.isArray(parties) || !Array.isArray(loans) || !Array.isArray(payments)) {
    throw new Error('Invalid backup format: expected arrays for parties, loans, and payments.');
  }

  db.exec('PRAGMA foreign_keys = OFF;');
  db.exec('BEGIN IMMEDIATE;');
  try {
    db.exec('DELETE FROM payments;');
    db.exec('DELETE FROM disbursements;');
    db.exec('DELETE FROM rate_changes;');
    db.exec('DELETE FROM loans;');
    db.exec('DELETE FROM parties;');
    db.exec('DELETE FROM settings;');

    const insSetting = db.prepare('INSERT INTO settings (key, value) VALUES (?, ?)');
    for (const r of settings) {
      insSetting.run(String(r.key), String(r.value ?? ''));
    }

    const insParty = db.prepare(`
      INSERT INTO parties (id, name, phone, email, address, city, party_type, id_proof, notes, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    for (const r of parties) {
      insParty.run(
        r.id, r.name, r.phone || '', r.email || '', r.address || '', r.city || '',
        r.party_type || 'both', r.id_proof || '', r.notes || '', r.created_at || new Date().toISOString()
      );
    }

    const insLoan = db.prepare(`
      INSERT INTO loans (id, loan_code, party_id, lender_id, direction, principal, interest_type, rate, rate_unit, compounding, day_count, start_date, due_date, status, closed_date, collateral, notes, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    for (const r of loans) {
      insLoan.run(
        r.id, r.loan_code, r.party_id, r.lender_id || null, r.direction, Number(r.principal), r.interest_type,
        Number(r.rate), r.rate_unit, r.compounding || 'monthly', 'actual',
        r.start_date, r.due_date || null, r.status || 'active', r.closed_date || null,
        r.collateral || '', r.notes || '', r.created_at || new Date().toISOString()
      );
    }

    const insRate = db.prepare(`
      INSERT INTO rate_changes (id, loan_id, effective_date, rate, rate_unit, notes, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `);
    for (const r of rate_changes) {
      insRate.run(
        r.id, r.loan_id, r.effective_date, Number(r.rate), r.rate_unit, r.notes || '', r.created_at || new Date().toISOString()
      );
    }

    const insDisb = db.prepare(`
      INSERT INTO disbursements (id, loan_id, date, amount, payment_mode, reference_no, notes, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `);
    for (const r of disbursements) {
      insDisb.run(
        r.id, r.loan_id, r.date, Number(r.amount), r.payment_mode || 'Cash', r.reference_no || '', r.notes || '', r.created_at || new Date().toISOString()
      );
    }

    const insPay = db.prepare(`
      INSERT INTO payments (id, receipt_no, loan_id, date, total_amount, interest_paid, principal_paid, payment_mode, reference_no, notes, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    for (const r of payments) {
      insPay.run(
        r.id, r.receipt_no, r.loan_id, r.date, Number(r.total_amount), Number(r.interest_paid || 0),
        Number(r.principal_paid || 0), r.payment_mode || 'Cash', r.reference_no || '', r.notes || '',
        r.created_at || new Date().toISOString()
      );
    }

    db.exec('COMMIT;');
  } catch (err) {
    db.exec('ROLLBACK;');
    throw err;
  } finally {
    db.exec('PRAGMA foreign_keys = ON;');
  }

  return {
    parties: parties.length,
    loans: loans.length,
    rate_changes: rate_changes.length,
    disbursements: disbursements.length,
    payments: payments.length
  };
}

function loadSampleData() {
  const existing = db.prepare('SELECT COUNT(*) as c FROM parties').get();
  if (existing.c > 0) {
    throw new Error('Sample data can only be loaded into an empty database.');
  }

  const today = new Date();
  const fmt = (d) => {
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
  };
  const offsetDays = (days) => {
    const d = new Date(today.getFullYear(), today.getMonth(), today.getDate() + days);
    return fmt(d);
  };

  db.exec('BEGIN IMMEDIATE;');
  try {
    const insParty = db.prepare(`
      INSERT INTO parties (name, phone, email, address, city, party_type, id_proof, notes)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const p1 = insParty.run('Rajesh Sharma', '9820112233', 'rajesh@example.com', '14 Station Road', 'Jaipur', 'customer', 'PAN-ABCDE1234F', 'Hardware shop owner, regular borrower').lastInsertRowid;
    const p2 = insParty.run('Meena Gupta', '9811445566', '', '22 Civil Lines', 'Jaipur', 'lender', '', 'Private family financier').lastInsertRowid;
    const p3 = insParty.run('Suresh Patel', '9898776655', 'suresh.p@example.com', '7 Market Yard', 'Ahmedabad', 'both', '', 'Wholesale supplier & occasional borrower').lastInsertRowid;
    const p4 = insParty.run('Anil Verma', '9765001122', '', '88 Nehru Nagar', 'Indore', 'customer', '', 'Textile trader').lastInsertRowid;

    const insLoan = db.prepare(`
      INSERT INTO loans (loan_code, party_id, direction, principal, interest_type, rate, rate_unit, compounding, day_count, start_date, due_date, status, collateral, notes)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    const l1 = insLoan.run('LN-0001', p1, 'lent', 200000, 'simple', 2.0, 'pm', 'monthly', 'actual', offsetDays(-180), offsetDays(10), 'active', 'Post-dated cheque #441201', 'Shop renovation working capital').lastInsertRowid;
    const l2 = insLoan.run('LN-0002', p4, 'lent', 150000, 'compound', 1.75, 'pm', 'monthly', 'actual', offsetDays(-120), offsetDays(-12), 'active', 'Gold ring pledged (12g)', 'Festival inventory purchase').lastInsertRowid;
    const l3 = insLoan.run('BR-0001', p2, 'borrowed', 300000, 'simple', 12.0, 'pa', 'yearly', 'actual', offsetDays(-210), offsetDays(155), 'active', '', 'Business expansion fund').lastInsertRowid;
    const l4 = insLoan.run('BR-0002', p3, 'borrowed', 100000, 'compound', 15.0, 'pa', 'quarterly', 'actual', offsetDays(-90), offsetDays(5), 'active', '', 'Short-term credit line').lastInsertRowid;
    const l5 = insLoan.run('LN-0003', p3, 'lent', 75000, 'simple', 1.5, 'pm', 'monthly', 'actual', offsetDays(-60), offsetDays(30), 'active', '', 'Freight advance').lastInsertRowid;

    const insRate = db.prepare(`
      INSERT INTO rate_changes (loan_id, effective_date, rate, rate_unit, notes)
      VALUES (?, ?, ?, ?, ?)
    `);
    insRate.run(l1, offsetDays(-90), 2.25, 'pm', 'Revised rate after 3 months as agreed');
    insRate.run(l3, offsetDays(-60), 13.5, 'pa', 'Rate aligned with bank lending revision');

    const insDisb = db.prepare(`
      INSERT INTO disbursements (loan_id, date, amount, payment_mode, reference_no, notes)
      VALUES (?, ?, ?, ?, ?, ?)
    `);
    insDisb.run(l1, offsetDays(-120), 50000, 'UPI', 'UPI-882910', 'Additional stock requirement');

    const insPay = db.prepare(`
      INSERT INTO payments (receipt_no, loan_id, date, total_amount, interest_paid, principal_paid, payment_mode, reference_no, notes)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    insPay.run('RCP-0001', l1, offsetDays(-100), 35000, 10000, 25000, 'Bank Transfer', 'IMPS-109283', 'First part repayment');
    insPay.run('RCP-0002', l3, offsetDays(-120), 25000, 9000, 16000, 'Bank Transfer', 'NEFT-445512', 'Quarterly interest + small principal');
    insPay.run('RCP-0003', l2, offsetDays(-60), 5250, 5250, 0, 'Cash', '', 'Two months interest paid');
    insPay.run('RCP-0004', l4, offsetDays(-30), 10000, 2500, 7500, 'UPI', 'UPI-331199', 'Partial payment');

    db.exec('COMMIT;');
  } catch (err) {
    db.exec('ROLLBACK;');
    throw err;
  }
}

module.exports = {
  db,
  DB_PATH,
  getSettings,
  updateSettings,
  nextLoanCode,
  nextReceiptNo,
  exportBackup,
  restoreBackup,
  loadSampleData
};
