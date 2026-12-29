'use strict';

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { URL } = require('node:url');

const {
  db,
  DB_PATH,
  getSettings,
  updateSettings,
  nextLoanCode,
  nextReceiptNo,
  exportBackup,
  restoreBackup,
  loadSampleData
} = require('./db');
const { calculateLoan, round2, todayISO } = require('./interest');

const PORT = Number(process.env.PORT) || 3456;
const PUBLIC_DIR = path.join(__dirname, 'public');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2'
};

function sendJSON(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store'
  });
  res.end(body);
}

function readBody(req, limitBytes = 15 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > limitBytes) {
        req.destroy();
        reject(new Error('Request body too large'));
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      if (!raw) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(new Error('Invalid JSON payload'));
      }
    });
    req.on('error', reject);
  });
}

function fetchLoanRelations(loanId) {
  return {
    rateChanges: db.prepare('SELECT * FROM rate_changes WHERE loan_id = ? ORDER BY effective_date ASC, id ASC').all(loanId),
    disbursements: db.prepare('SELECT * FROM disbursements WHERE loan_id = ? ORDER BY date ASC, id ASC').all(loanId),
    payments: db.prepare('SELECT * FROM payments WHERE loan_id = ? ORDER BY date ASC, id ASC').all(loanId)
  };
}

function enrichLoan(loan, asOfDate = todayISO(), includeBreakdown = false) {
  const rel = fetchLoanRelations(loan.id);
  const calc = calculateLoan({
    loan,
    rateChanges: rel.rateChanges,
    disbursements: rel.disbursements,
    payments: rel.payments,
    asOfDate
  });
  if (!includeBreakdown) {
    delete calc.breakdown;
  }
  return {
    ...loan,
    party_name: loan.party_name || '',
    party_phone: loan.party_phone || '',
    lender_name: loan.lender_name || '',
    lender_phone: loan.lender_phone || '',
    rate_changes_count: rel.rateChanges.length,
    disbursements_count: rel.disbursements.length,
    payments_count: rel.payments.length,
    calc,
    ...(includeBreakdown ? {
      rate_changes: rel.rateChanges,
      disbursements: rel.disbursements,
      payments: rel.payments
    } : {})
  };
}

function getAllEnrichedLoans(asOfDate = todayISO()) {
  const rows = db.prepare(`
    SELECT l.*, p.name AS party_name, p.phone AS party_phone,
           lp.name AS lender_name, lp.phone AS lender_phone
    FROM loans l
    JOIN parties p ON p.id = l.party_id
    LEFT JOIN parties lp ON lp.id = l.lender_id
    ORDER BY l.id DESC
  `).all();
  return rows.map((row) => enrichLoan(row, asOfDate, false));
}

function csvEscape(val) {
  const str = String(val ?? '');
  if (/[",\n\r]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

function sendCSV(res, filename, headers, rows) {
  const lines = [headers.map(csvEscape).join(',')];
  for (const row of rows) {
    lines.push(row.map(csvEscape).join(','));
  }
  // UTF-8 BOM so Microsoft Excel renders ₹ and Indic characters cleanly
  const content = '\uFEFF' + lines.join('\r\n');
  res.writeHead(200, {
    'Content-Type': 'text/csv; charset=utf-8',
    'Content-Disposition': `attachment; filename="${filename}"`,
    'Cache-Control': 'no-store'
  });
  res.end(content);
}

function serveStatic(reqPath, res) {
  const cleanPath = reqPath === '/' ? '/index.html' : reqPath;
  const fullPath = path.normalize(path.join(PUBLIC_DIR, cleanPath));
  if (!fullPath.startsWith(PUBLIC_DIR)) {
    res.writeHead(403);
    res.end('Forbidden');
    return;
  }
  fs.readFile(fullPath, (err, content) => {
    if (err) {
      // Fallback to SPA index.html for unknown non-asset paths
      if (!path.extname(cleanPath)) {
        fs.readFile(path.join(PUBLIC_DIR, 'index.html'), (err2, html) => {
          if (err2) {
            res.writeHead(404);
            res.end('Not found');
            return;
          }
          res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
          res.end(html);
        });
        return;
      }
      res.writeHead(404);
      res.end('Not found');
      return;
    }
    const ext = path.extname(fullPath).toLowerCase();
    res.writeHead(200, {
      'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
      'Cache-Control': 'no-store'
    });
    res.end(content);
  });
}

function validateDate(d, label = 'Date') {
  if (!d || !/^\d{4}-\d{2}-\d{2}$/.test(String(d))) {
    throw new Error(`${label} must be in YYYY-MM-DD format.`);
  }
  return String(d);
}

async function handleAPI(req, res, url) {
  const p = url.pathname;
  const method = req.method;
  const asOf = url.searchParams.get('as_of') && /^\d{4}-\d{2}-\d{2}$/.test(url.searchParams.get('as_of'))
    ? url.searchParams.get('as_of')
    : todayISO();

  // ---- Dashboard ----
  if (p === '/api/dashboard' && method === 'GET') {
    const loans = getAllEnrichedLoans(asOf);
    const settings = getSettings();
    const reminderDays = Math.max(1, parseInt(settings.reminder_days || '14', 10));

    let totalLentPrincipal = 0;
    let totalLentInterest = 0;
    let totalLentOutstanding = 0;
    let totalBorrowedPrincipal = 0;
    let totalBorrowedInterest = 0;
    let totalBorrowedOutstanding = 0;
    let totalInterestEarned = 0;
    let totalInterestPaidOut = 0;
    let activeLentCount = 0;
    let activeBorrowedCount = 0;
    let overdueCount = 0;
    let upcomingCount = 0;

    const overdueLoans = [];
    const upcomingLoans = [];

    for (const l of loans) {
      if (l.direction === 'lent') {
        totalInterestEarned += l.calc.total_interest_paid;
        if (l.status === 'active') {
          activeLentCount += 1;
          totalLentPrincipal += l.calc.outstanding_principal;
          totalLentInterest += l.calc.outstanding_interest;
          totalLentOutstanding += l.calc.total_outstanding;
        }
      } else {
        totalInterestPaidOut += l.calc.total_interest_paid;
        if (l.status === 'active') {
          activeBorrowedCount += 1;
          totalBorrowedPrincipal += l.calc.outstanding_principal;
          totalBorrowedInterest += l.calc.outstanding_interest;
          totalBorrowedOutstanding += l.calc.total_outstanding;
        }
      }

      if (l.status === 'active' && l.calc.is_overdue) {
        overdueCount += 1;
        overdueLoans.push(l);
      } else if (
        l.status === 'active' &&
        l.calc.days_until_due !== null &&
        l.calc.days_until_due >= 0 &&
        l.calc.days_until_due <= reminderDays &&
        l.calc.total_outstanding > 0.01
      ) {
        upcomingCount += 1;
        upcomingLoans.push(l);
      }
    }

    overdueLoans.sort((a, b) => b.calc.days_overdue - a.calc.days_overdue);
    upcomingLoans.sort((a, b) => a.calc.days_until_due - b.calc.days_until_due);

    const recentPayments = db.prepare(`
      SELECT py.*, l.loan_code, l.direction, p.name AS party_name
      FROM payments py
      JOIN loans l ON l.id = py.loan_id
      JOIN parties p ON p.id = l.party_id
      ORDER BY py.date DESC, py.id DESC
      LIMIT 10
    `).all();

    // 6-month cash flow (inflow = payments received on lent loans + borrowings taken;
    // outflow = loans lent + payments made on borrowed loans)
    const months = [];
    const now = new Date();
    for (let i = 5; i >= 0; i--) {
      const dt = new Date(now.getFullYear(), now.getMonth() - i, 1);
      const ym = `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}`;
      const label = dt.toLocaleString('en-IN', { month: 'short', year: '2-digit' });
      months.push({ ym, label, inflow: 0, outflow: 0, interest_in: 0, interest_out: 0 });
    }
    const monthMap = new Map(months.map((m) => [m.ym, m]));

    const allPayRows = db.prepare(`
      SELECT py.date, py.total_amount, py.interest_paid, l.direction
      FROM payments py JOIN loans l ON l.id = py.loan_id
    `).all();
    for (const r of allPayRows) {
      const m = monthMap.get(String(r.date).slice(0, 7));
      if (!m) continue;
      if (r.direction === 'lent') {
        m.inflow = round2(m.inflow + r.total_amount);
        m.interest_in = round2(m.interest_in + r.interest_paid);
      } else {
        m.outflow = round2(m.outflow + r.total_amount);
        m.interest_out = round2(m.interest_out + r.interest_paid);
      }
    }

    const allLoanRows = db.prepare('SELECT start_date, principal, direction FROM loans').all();
    for (const r of allLoanRows) {
      const m = monthMap.get(String(r.start_date).slice(0, 7));
      if (!m) continue;
      if (r.direction === 'lent') {
        m.outflow = round2(m.outflow + r.principal);
      } else {
        m.inflow = round2(m.inflow + r.principal);
      }
    }

    const allDisbRows = db.prepare(`
      SELECT d.date, d.amount, l.direction FROM disbursements d JOIN loans l ON l.id = d.loan_id
    `).all();
    for (const r of allDisbRows) {
      const m = monthMap.get(String(r.date).slice(0, 7));
      if (!m) continue;
      if (r.direction === 'lent') {
        m.outflow = round2(m.outflow + r.amount);
      } else {
        m.inflow = round2(m.inflow + r.amount);
      }
    }

    const partyCount = db.prepare('SELECT COUNT(*) AS c FROM parties').get().c;

    return sendJSON(res, 200, {
      as_of_date: asOf,
      party_count: partyCount,
      loan_count: loans.length,
      summary: {
        total_lent_principal: round2(totalLentPrincipal),
        total_lent_interest: round2(totalLentInterest),
        total_lent_outstanding: round2(totalLentOutstanding),
        total_borrowed_principal: round2(totalBorrowedPrincipal),
        total_borrowed_interest: round2(totalBorrowedInterest),
        total_borrowed_outstanding: round2(totalBorrowedOutstanding),
        net_position: round2(totalLentOutstanding - totalBorrowedOutstanding),
        net_principal: round2(totalLentPrincipal - totalBorrowedPrincipal),
        total_interest_earned: round2(totalInterestEarned),
        total_interest_paid_out: round2(totalInterestPaidOut),
        net_interest_realized: round2(totalInterestEarned - totalInterestPaidOut),
        active_lent_count: activeLentCount,
        active_borrowed_count: activeBorrowedCount,
        overdue_count: overdueCount,
        upcoming_count: upcomingCount,
        reminder_days: reminderDays
      },
      overdue_loans: overdueLoans.slice(0, 8),
      upcoming_loans: upcomingLoans.slice(0, 8),
      recent_payments: recentPayments,
      monthly_cashflow: months
    });
  }

  // ---- Parties ----
  if (p === '/api/parties' && method === 'GET') {
    const parties = db.prepare('SELECT * FROM parties ORDER BY name COLLATE NOCASE ASC').all();
    const loans = getAllEnrichedLoans(asOf);
    const byParty = new Map();
    for (const l of loans) {
      if (!byParty.has(l.party_id)) byParty.set(l.party_id, []);
      byParty.get(l.party_id).push(l);
    }

    const enriched = parties.map((pt) => {
      const pLoans = byParty.get(pt.id) || [];
      let lentOut = 0;
      let borrowedOut = 0;
      let lentPrincipal = 0;
      let borrowedPrincipal = 0;
      let lentInterest = 0;
      let borrowedInterest = 0;
      let activeCount = 0;
      let overdueCount = 0;

      for (const l of pLoans) {
        if (l.status === 'active') {
          activeCount += 1;
          if (l.calc.is_overdue) overdueCount += 1;
          if (l.direction === 'lent') {
            lentPrincipal += l.calc.outstanding_principal;
            lentInterest += l.calc.outstanding_interest;
            lentOut += l.calc.total_outstanding;
          } else {
            borrowedPrincipal += l.calc.outstanding_principal;
            borrowedInterest += l.calc.outstanding_interest;
            borrowedOut += l.calc.total_outstanding;
          }
        }
      }

      return {
        ...pt,
        total_loans: pLoans.length,
        active_loans: activeCount,
        overdue_loans: overdueCount,
        lent_principal: round2(lentPrincipal),
        lent_interest: round2(lentInterest),
        lent_outstanding: round2(lentOut),
        borrowed_principal: round2(borrowedPrincipal),
        borrowed_interest: round2(borrowedInterest),
        borrowed_outstanding: round2(borrowedOut),
        net_balance: round2(lentOut - borrowedOut)
      };
    });

    return sendJSON(res, 200, { as_of_date: asOf, parties: enriched });
  }

  if (p === '/api/parties' && method === 'POST') {
    const body = await readBody(req);
    const name = String(body.name || '').trim();
    if (!name) return sendJSON(res, 400, { error: 'Party name is required.' });
    const partyType = ['customer', 'lender', 'both'].includes(body.party_type) ? body.party_type : 'both';

    const info = db.prepare(`
      INSERT INTO parties (name, phone, email, address, city, party_type, id_proof, notes)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      name,
      String(body.phone || '').trim(),
      String(body.email || '').trim(),
      String(body.address || '').trim(),
      String(body.city || '').trim(),
      partyType,
      String(body.id_proof || '').trim(),
      String(body.notes || '').trim()
    );
    const created = db.prepare('SELECT * FROM parties WHERE id = ?').get(info.lastInsertRowid);
    return sendJSON(res, 201, created);
  }

  const partyMatch = /^\/api\/parties\/(\d+)$/.exec(p);
  if (partyMatch) {
    const partyId = Number(partyMatch[1]);
    if (method === 'GET') {
      const party = db.prepare('SELECT * FROM parties WHERE id = ?').get(partyId);
      if (!party) return sendJSON(res, 404, { error: 'Party not found.' });
      const loanRows = db.prepare(`
        SELECT l.*, p.name AS party_name, p.phone AS party_phone,
               lp.name AS lender_name, lp.phone AS lender_phone
        FROM loans l
        JOIN parties p ON p.id = l.party_id
        LEFT JOIN parties lp ON lp.id = l.lender_id
        WHERE l.party_id = ?
        ORDER BY l.start_date DESC, l.id DESC
      `).all(partyId);
      const loans = loanRows.map((row) => enrichLoan(row, asOf, false));

      const payments = db.prepare(`
        SELECT py.*, l.loan_code, l.direction
        FROM payments py JOIN loans l ON l.id = py.loan_id
        WHERE l.party_id = ?
        ORDER BY py.date DESC, py.id DESC
      `).all(partyId);

      const disbursements = db.prepare(`
        SELECT d.*, l.loan_code, l.direction
        FROM disbursements d JOIN loans l ON l.id = d.loan_id
        WHERE l.party_id = ?
        ORDER BY d.date DESC, d.id DESC
      `).all(partyId);

      // Combined chronological timeline
      const timeline = [];
      for (const l of loans) {
        timeline.push({
          date: l.start_date,
          kind: l.direction === 'lent' ? 'loan_lent' : 'loan_borrowed',
          ref: l.loan_code,
          loan_id: l.id,
          description: l.direction === 'lent'
            ? `Money lent (${l.interest_type}, ${l.rate}% ${l.rate_unit === 'pm' ? 'p.m.' : 'p.a.'})`
            : `Money borrowed (${l.interest_type}, ${l.rate}% ${l.rate_unit === 'pm' ? 'p.m.' : 'p.a.'})`,
          amount: l.principal,
          direction: l.direction,
          notes: l.notes
        });
      }
      for (const d of disbursements) {
        timeline.push({
          date: d.date,
          kind: 'disbursement',
          ref: d.loan_code,
          loan_id: d.loan_id,
          description: `Top-up principal (${d.payment_mode})`,
          amount: d.amount,
          direction: d.direction,
          notes: d.notes
        });
      }
      for (const py of payments) {
        timeline.push({
          date: py.date,
          kind: 'payment',
          ref: py.receipt_no,
          loan_id: py.loan_id,
          payment_id: py.id,
          description: `Payment on ${py.loan_code} (${py.payment_mode}) — Int: ${py.interest_paid}, Pri: ${py.principal_paid}`,
          amount: py.total_amount,
          interest_paid: py.interest_paid,
          principal_paid: py.principal_paid,
          direction: py.direction,
          notes: py.notes
        });
      }
      timeline.sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));

      let lentOut = 0;
      let borrowedOut = 0;
      let lentInt = 0;
      let borrowedInt = 0;
      let lentPri = 0;
      let borrowedPri = 0;
      for (const l of loans) {
        if (l.status === 'active') {
          if (l.direction === 'lent') {
            lentPri += l.calc.outstanding_principal;
            lentInt += l.calc.outstanding_interest;
            lentOut += l.calc.total_outstanding;
          } else {
            borrowedPri += l.calc.outstanding_principal;
            borrowedInt += l.calc.outstanding_interest;
            borrowedOut += l.calc.total_outstanding;
          }
        }
      }

      return sendJSON(res, 200, {
        as_of_date: asOf,
        party,
        summary: {
          lent_principal: round2(lentPri),
          lent_interest: round2(lentInt),
          lent_outstanding: round2(lentOut),
          borrowed_principal: round2(borrowedPri),
          borrowed_interest: round2(borrowedInt),
          borrowed_outstanding: round2(borrowedOut),
          net_balance: round2(lentOut - borrowedOut)
        },
        loans,
        payments,
        timeline
      });
    }

    if (method === 'PUT') {
      const existing = db.prepare('SELECT * FROM parties WHERE id = ?').get(partyId);
      if (!existing) return sendJSON(res, 404, { error: 'Party not found.' });
      const body = await readBody(req);
      const name = String(body.name ?? existing.name).trim();
      if (!name) return sendJSON(res, 400, { error: 'Party name is required.' });
      const partyType = ['customer', 'lender', 'both'].includes(body.party_type) ? body.party_type : existing.party_type;
      db.prepare(`
        UPDATE parties SET name = ?, phone = ?, email = ?, address = ?, city = ?, party_type = ?, id_proof = ?, notes = ?
        WHERE id = ?
      `).run(
        name,
        String(body.phone ?? existing.phone).trim(),
        String(body.email ?? existing.email).trim(),
        String(body.address ?? existing.address).trim(),
        String(body.city ?? existing.city).trim(),
        partyType,
        String(body.id_proof ?? existing.id_proof).trim(),
        String(body.notes ?? existing.notes).trim(),
        partyId
      );
      return sendJSON(res, 200, db.prepare('SELECT * FROM parties WHERE id = ?').get(partyId));
    }

    if (method === 'DELETE') {
      const existing = db.prepare('SELECT * FROM parties WHERE id = ?').get(partyId);
      if (!existing) return sendJSON(res, 404, { error: 'Party not found.' });
      db.prepare('DELETE FROM parties WHERE id = ?').run(partyId);
      return sendJSON(res, 200, { ok: true });
    }
  }

  // ---- Loans ----
  if (p === '/api/loans' && method === 'GET') {
    const loans = getAllEnrichedLoans(asOf);
    return sendJSON(res, 200, { as_of_date: asOf, loans });
  }

  if (p === '/api/loans' && method === 'POST') {
    const body = await readBody(req);
    const partyId = Number(body.party_id);
    const party = db.prepare('SELECT * FROM parties WHERE id = ?').get(partyId);
    if (!party) return sendJSON(res, 400, { error: 'Valid party is required.' });

    let lenderId = null;
    if (body.lender_id !== undefined && body.lender_id !== null && body.lender_id !== '') {
      const lid = Number(body.lender_id);
      const lender = db.prepare('SELECT id FROM parties WHERE id = ?').get(lid);
      if (!lender) return sendJSON(res, 400, { error: 'Valid lender is required.' });
      lenderId = lid;
    }

    const direction = body.direction === 'borrowed' ? 'borrowed' : 'lent';
    const principal = Number(body.principal);
    if (!Number.isFinite(principal) || principal <= 0) {
      return sendJSON(res, 400, { error: 'Principal amount must be greater than 0.' });
    }
    const interestType = body.interest_type === 'compound' ? 'compound' : 'simple';
    const rate = Number(body.rate);
    if (!Number.isFinite(rate) || rate < 0) {
      return sendJSON(res, 400, { error: 'Interest rate must be 0 or greater.' });
    }
    const rateUnit = body.rate_unit === 'pa' ? 'pa' : 'pm';
    const compounding = ['monthly', 'quarterly', 'half_yearly', 'yearly'].includes(body.compounding)
      ? body.compounding : 'monthly';
    const dayCount = 'actual';
    const startDate = validateDate(body.start_date, 'Start date');
    const dueDate = body.due_date ? validateDate(body.due_date, 'Due date') : null;
    const loanCode = String(body.loan_code || '').trim() || nextLoanCode(direction);

    const info = db.prepare(`
      INSERT INTO loans (loan_code, party_id, lender_id, direction, principal, interest_type, rate, rate_unit, compounding, day_count, start_date, due_date, status, collateral, notes)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?)
    `).run(
      loanCode, partyId, lenderId, direction, principal, interestType, rate, rateUnit,
      compounding, dayCount, startDate, dueDate,
      String(body.collateral || '').trim(),
      String(body.notes || '').trim()
    );

    const created = db.prepare(`
      SELECT l.*, p.name AS party_name, p.phone AS party_phone,
             lp.name AS lender_name, lp.phone AS lender_phone
      FROM loans l
      JOIN parties p ON p.id = l.party_id
      LEFT JOIN parties lp ON lp.id = l.lender_id
      WHERE l.id = ?
    `).get(info.lastInsertRowid);
    return sendJSON(res, 201, enrichLoan(created, asOf, true));
  }

  const loanMatch = /^\/api\/loans\/(\d+)$/.exec(p);
  if (loanMatch) {
    const loanId = Number(loanMatch[1]);
    if (method === 'GET') {
      const row = db.prepare(`
        SELECT l.*, p.name AS party_name, p.phone AS party_phone, p.address AS party_address, p.city AS party_city,
               lp.name AS lender_name, lp.phone AS lender_phone
        FROM loans l
        JOIN parties p ON p.id = l.party_id
        LEFT JOIN parties lp ON lp.id = l.lender_id
        WHERE l.id = ?
      `).get(loanId);
      if (!row) return sendJSON(res, 404, { error: 'Loan not found.' });
      return sendJSON(res, 200, enrichLoan(row, asOf, true));
    }

    if (method === 'PUT') {
      const existing = db.prepare('SELECT * FROM loans WHERE id = ?').get(loanId);
      if (!existing) return sendJSON(res, 404, { error: 'Loan not found.' });
      const body = await readBody(req);

      const partyId = body.party_id !== undefined ? Number(body.party_id) : existing.party_id;
      let lenderId = existing.lender_id || null;
      if (body.lender_id !== undefined) {
        if (body.lender_id === null || body.lender_id === '') {
          lenderId = null;
        } else {
          const lid = Number(body.lender_id);
          const lender = db.prepare('SELECT id FROM parties WHERE id = ?').get(lid);
          if (!lender) return sendJSON(res, 400, { error: 'Valid lender is required.' });
          lenderId = lid;
        }
      }
      const direction = body.direction !== undefined ? (body.direction === 'borrowed' ? 'borrowed' : 'lent') : existing.direction;
      const principal = body.principal !== undefined ? Number(body.principal) : existing.principal;
      const interestType = body.interest_type !== undefined ? (body.interest_type === 'compound' ? 'compound' : 'simple') : existing.interest_type;
      const rate = body.rate !== undefined ? Number(body.rate) : existing.rate;
      const rateUnit = body.rate_unit !== undefined ? (body.rate_unit === 'pa' ? 'pa' : 'pm') : existing.rate_unit;
      const compounding = ['monthly', 'quarterly', 'half_yearly', 'yearly'].includes(body.compounding) ? body.compounding : existing.compounding;
      const dayCount = 'actual';
      const startDate = body.start_date !== undefined ? validateDate(body.start_date, 'Start date') : existing.start_date;
      const dueDate = body.due_date === '' || body.due_date === null
        ? null
        : (body.due_date !== undefined ? validateDate(body.due_date, 'Due date') : existing.due_date);
      const status = body.status !== undefined ? (body.status === 'closed' ? 'closed' : 'active') : existing.status;
      const closedDate = status === 'closed'
        ? (body.closed_date ? validateDate(body.closed_date, 'Closed date') : (existing.closed_date || todayISO()))
        : null;

      if (!Number.isFinite(principal) || principal <= 0) {
        return sendJSON(res, 400, { error: 'Principal must be greater than 0.' });
      }
      if (!Number.isFinite(rate) || rate < 0) {
        return sendJSON(res, 400, { error: 'Rate must be 0 or greater.' });
      }

      db.prepare(`
        UPDATE loans SET party_id = ?, lender_id = ?, direction = ?, principal = ?, interest_type = ?, rate = ?, rate_unit = ?,
          compounding = ?, day_count = ?, start_date = ?, due_date = ?, status = ?, closed_date = ?, collateral = ?, notes = ?
        WHERE id = ?
      `).run(
        partyId, lenderId, direction, principal, interestType, rate, rateUnit, compounding, dayCount,
        startDate, dueDate, status, closedDate,
        String(body.collateral ?? existing.collateral).trim(),
        String(body.notes ?? existing.notes).trim(),
        loanId
      );

      const updated = db.prepare(`
        SELECT l.*, p.name AS party_name, p.phone AS party_phone,
               lp.name AS lender_name, lp.phone AS lender_phone
        FROM loans l
        JOIN parties p ON p.id = l.party_id
        LEFT JOIN parties lp ON lp.id = l.lender_id
        WHERE l.id = ?
      `).get(loanId);
      return sendJSON(res, 200, enrichLoan(updated, asOf, true));
    }

    if (method === 'DELETE') {
      const existing = db.prepare('SELECT * FROM loans WHERE id = ?').get(loanId);
      if (!existing) return sendJSON(res, 404, { error: 'Loan not found.' });
      db.prepare('DELETE FROM loans WHERE id = ?').run(loanId);
      return sendJSON(res, 200, { ok: true });
    }
  }

  // ---- Variable Rate Changes ----
  const rateChangePostMatch = /^\/api\/loans\/(\d+)\/rates$/.exec(p);
  if (rateChangePostMatch && method === 'POST') {
    const loanId = Number(rateChangePostMatch[1]);
    const loan = db.prepare('SELECT * FROM loans WHERE id = ?').get(loanId);
    if (!loan) return sendJSON(res, 404, { error: 'Loan not found.' });
    const body = await readBody(req);
    const effectiveDate = validateDate(body.effective_date, 'Effective date');
    const rate = Number(body.rate);
    if (!Number.isFinite(rate) || rate < 0) return sendJSON(res, 400, { error: 'Rate must be 0 or greater.' });
    const rateUnit = body.rate_unit === 'pa' ? 'pa' : 'pm';

    db.prepare(`
      INSERT INTO rate_changes (loan_id, effective_date, rate, rate_unit, notes)
      VALUES (?, ?, ?, ?, ?)
    `).run(loanId, effectiveDate, rate, rateUnit, String(body.notes || '').trim());

    const updated = db.prepare(`
      SELECT l.*, p.name AS party_name, p.phone AS party_phone,
             lp.name AS lender_name, lp.phone AS lender_phone
      FROM loans l
      JOIN parties p ON p.id = l.party_id
      LEFT JOIN parties lp ON lp.id = l.lender_id
      WHERE l.id = ?
    `).get(loanId);
    return sendJSON(res, 201, enrichLoan(updated, asOf, true));
  }

  const rateDelMatch = /^\/api\/rates\/(\d+)$/.exec(p);
  if (rateDelMatch && method === 'DELETE') {
    const id = Number(rateDelMatch[1]);
    db.prepare('DELETE FROM rate_changes WHERE id = ?').run(id);
    return sendJSON(res, 200, { ok: true });
  }

  // ---- Additional Disbursements (Top-ups) ----
  const disbPostMatch = /^\/api\/loans\/(\d+)\/disbursements$/.exec(p);
  if (disbPostMatch && method === 'POST') {
    const loanId = Number(disbPostMatch[1]);
    const loan = db.prepare('SELECT * FROM loans WHERE id = ?').get(loanId);
    if (!loan) return sendJSON(res, 404, { error: 'Loan not found.' });
    const body = await readBody(req);
    const date = validateDate(body.date, 'Disbursement date');
    const amount = Number(body.amount);
    if (!Number.isFinite(amount) || amount <= 0) return sendJSON(res, 400, { error: 'Amount must be greater than 0.' });

    db.prepare(`
      INSERT INTO disbursements (loan_id, date, amount, payment_mode, reference_no, notes)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(
      loanId, date, amount,
      String(body.payment_mode || 'Cash').trim(),
      String(body.reference_no || '').trim(),
      String(body.notes || '').trim()
    );

    const updated = db.prepare(`
      SELECT l.*, p.name AS party_name, p.phone AS party_phone
      FROM loans l JOIN parties p ON p.id = l.party_id WHERE l.id = ?
    `).get(loanId);
    return sendJSON(res, 201, enrichLoan(updated, asOf, true));
  }

  const disbDelMatch = /^\/api\/disbursements\/(\d+)$/.exec(p);
  if (disbDelMatch && method === 'DELETE') {
    const id = Number(disbDelMatch[1]);
    db.prepare('DELETE FROM disbursements WHERE id = ?').run(id);
    return sendJSON(res, 200, { ok: true });
  }

  // ---- Payments ----
  if (p === '/api/payments' && method === 'GET') {
    const rows = db.prepare(`
      SELECT py.*, l.loan_code, l.direction, p.id AS party_id, p.name AS party_name
      FROM payments py
      JOIN loans l ON l.id = py.loan_id
      JOIN parties p ON p.id = l.party_id
      ORDER BY py.date DESC, py.id DESC
    `).all();
    return sendJSON(res, 200, { payments: rows });
  }

  const payPostMatch = /^\/api\/loans\/(\d+)\/payments$/.exec(p);
  if (payPostMatch && method === 'POST') {
    const loanId = Number(payPostMatch[1]);
    const loan = db.prepare('SELECT * FROM loans WHERE id = ?').get(loanId);
    if (!loan) return sendJSON(res, 404, { error: 'Loan not found.' });
    const body = await readBody(req);
    const date = validateDate(body.date, 'Payment date');

    const interestPaid = round2(Math.max(0, Number(body.interest_paid || 0)));
    const principalPaid = round2(Math.max(0, Number(body.principal_paid || 0)));
    const totalAmount = round2(
      body.total_amount !== undefined ? Number(body.total_amount) : interestPaid + principalPaid
    );

    if (!Number.isFinite(totalAmount) || totalAmount <= 0) {
      return sendJSON(res, 400, { error: 'Total payment amount must be greater than 0.' });
    }
    if (Math.abs((interestPaid + principalPaid) - totalAmount) > 0.05) {
      return sendJSON(res, 400, { error: 'Interest Paid + Principal Paid must equal Total Amount.' });
    }

    const receiptNo = String(body.receipt_no || '').trim() || nextReceiptNo();
    const info = db.prepare(`
      INSERT INTO payments (receipt_no, loan_id, date, total_amount, interest_paid, principal_paid, payment_mode, reference_no, notes)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      receiptNo, loanId, date, totalAmount, interestPaid, principalPaid,
      String(body.payment_mode || 'Cash').trim(),
      String(body.reference_no || '').trim(),
      String(body.notes || '').trim()
    );

    // Optional auto-close if user requested closing the loan on settlement
    if (body.close_loan) {
      db.prepare("UPDATE loans SET status = 'closed', closed_date = ? WHERE id = ?").run(date, loanId);
    }

    const createdPayment = db.prepare('SELECT * FROM payments WHERE id = ?').get(info.lastInsertRowid);
    const updatedLoan = db.prepare(`
      SELECT l.*, p.name AS party_name, p.phone AS party_phone,
             lp.name AS lender_name, lp.phone AS lender_phone
      FROM loans l
      JOIN parties p ON p.id = l.party_id
      LEFT JOIN parties lp ON lp.id = l.lender_id
      WHERE l.id = ?
    `).get(loanId);

    return sendJSON(res, 201, {
      payment: createdPayment,
      loan: enrichLoan(updatedLoan, asOf, true)
    });
  }

  const payDelMatch = /^\/api\/payments\/(\d+)$/.exec(p);
  if (payDelMatch && method === 'DELETE') {
    const id = Number(payDelMatch[1]);
    db.prepare('DELETE FROM payments WHERE id = ?').run(id);
    return sendJSON(res, 200, { ok: true });
  }

  // ---- Interest Preview / Standalone Calculator ----
  if (p === '/api/calculate-preview' && method === 'POST') {
    const body = await readBody(req);
    const loan = {
      start_date: validateDate(body.start_date, 'Start date'),
      principal: Math.max(0, Number(body.principal || 0)),
      interest_type: body.interest_type === 'compound' ? 'compound' : 'simple',
      rate: Math.max(0, Number(body.rate || 0)),
      rate_unit: body.rate_unit === 'pa' ? 'pa' : 'pm',
      compounding: ['monthly', 'quarterly', 'half_yearly', 'yearly'].includes(body.compounding) ? body.compounding : 'monthly',
      day_count: 'actual',
      status: 'active',
      due_date: null
    };
    const asOfDate = validateDate(body.as_of_date || todayISO(), 'End date');
    const rateChanges = Array.isArray(body.rate_changes) ? body.rate_changes : [];
    const disbursements = Array.isArray(body.disbursements) ? body.disbursements : [];
    const payments = Array.isArray(body.payments) ? body.payments : [];
    const result = calculateLoan({ loan, rateChanges, disbursements, payments, asOfDate });
    return sendJSON(res, 200, result);
  }

  // ---- Auto-allocation quote for a specific loan & payment date ----
  const quoteMatch = /^\/api\/loans\/(\d+)\/quote$/.exec(p);
  if (quoteMatch && method === 'GET') {
    const loanId = Number(quoteMatch[1]);
    const row = db.prepare('SELECT * FROM loans WHERE id = ?').get(loanId);
    if (!row) return sendJSON(res, 404, { error: 'Loan not found.' });
    const date = url.searchParams.get('date') && /^\d{4}-\d{2}-\d{2}$/.test(url.searchParams.get('date'))
      ? url.searchParams.get('date')
      : todayISO();
    const rel = fetchLoanRelations(loanId);
    const calc = calculateLoan({ loan: row, ...rel, asOfDate: date });
    return sendJSON(res, 200, {
      date,
      outstanding_principal: calc.outstanding_principal,
      outstanding_interest: calc.outstanding_interest,
      total_outstanding: calc.total_outstanding
    });
  }

  // ---- Reports ----
  if (p === '/api/reports/summary' && method === 'GET') {
    const fromDate = url.searchParams.get('from') || '2000-01-01';
    const toDate = url.searchParams.get('to') || todayISO();

    const payments = db.prepare(`
      SELECT py.*, l.loan_code, l.direction, p.name AS party_name
      FROM payments py
      JOIN loans l ON l.id = py.loan_id
      JOIN parties p ON p.id = l.party_id
      WHERE py.date >= ? AND py.date <= ?
      ORDER BY py.date DESC, py.id DESC
    `).all(fromDate, toDate);

    let interestReceived = 0;
    let principalRecovered = 0;
    let interestPaid = 0;
    let principalRepaid = 0;
    for (const py of payments) {
      if (py.direction === 'lent') {
        interestReceived += py.interest_paid;
        principalRecovered += py.principal_paid;
      } else {
        interestPaid += py.interest_paid;
        principalRepaid += py.principal_paid;
      }
    }

    const loans = getAllEnrichedLoans(asOf);
    const partyTotals = new Map();
    for (const l of loans) {
      if (!partyTotals.has(l.party_id)) {
        partyTotals.set(l.party_id, {
          party_id: l.party_id,
          party_name: l.party_name,
          lent_outstanding: 0,
          borrowed_outstanding: 0,
          lent_interest_due: 0,
          borrowed_interest_due: 0,
          interest_earned: 0,
          interest_paid: 0
        });
      }
      const pt = partyTotals.get(l.party_id);
      if (l.direction === 'lent') {
        pt.interest_earned += l.calc.total_interest_paid;
        if (l.status === 'active') {
          pt.lent_outstanding += l.calc.total_outstanding;
          pt.lent_interest_due += l.calc.outstanding_interest;
        }
      } else {
        pt.interest_paid += l.calc.total_interest_paid;
        if (l.status === 'active') {
          pt.borrowed_outstanding += l.calc.total_outstanding;
          pt.borrowed_interest_due += l.calc.outstanding_interest;
        }
      }
    }

    const byParty = Array.from(partyTotals.values()).map((pt) => ({
      ...pt,
      lent_outstanding: round2(pt.lent_outstanding),
      borrowed_outstanding: round2(pt.borrowed_outstanding),
      lent_interest_due: round2(pt.lent_interest_due),
      borrowed_interest_due: round2(pt.borrowed_interest_due),
      interest_earned: round2(pt.interest_earned),
      interest_paid: round2(pt.interest_paid),
      net_balance: round2(pt.lent_outstanding - pt.borrowed_outstanding)
    })).sort((a, b) => Math.abs(b.net_balance) - Math.abs(a.net_balance));

    return sendJSON(res, 200, {
      from: fromDate,
      to: toDate,
      as_of_date: asOf,
      totals: {
        interest_received: round2(interestReceived),
        principal_recovered: round2(principalRecovered),
        interest_paid: round2(interestPaid),
        principal_repaid: round2(principalRepaid),
        net_interest_cashflow: round2(interestReceived - interestPaid)
      },
      payments,
      by_party: byParty
    });
  }

  // ---- CSV Exports (Excel compatible with UTF-8 BOM) ----
  if (p === '/api/export/loans.csv' && method === 'GET') {
    const loans = getAllEnrichedLoans(asOf);
    const headers = [
      'Loan Code', 'Direction', 'Party', 'Phone', 'Lender', 'Status', 'Start Date', 'Due Date',
      'Initial Principal (₹)', 'Total Disbursed (₹)', 'Interest Type', 'Compounding',
      'Current Rate', 'Rate Unit', 'Interest Accrued (₹)', 'Interest Paid (₹)',
      'Principal Paid (₹)', 'Outstanding Principal (₹)', 'Outstanding Interest (₹)',
      'Total Outstanding (₹)', 'Days Overdue', 'Collateral', 'Notes'
    ];
    const rows = loans.map((l) => [
      l.loan_code, l.direction === 'lent' ? 'Lent' : 'Borrowed', l.party_name, l.party_phone,
      l.lender_name || 'Self', l.status, l.start_date, l.due_date || '', l.principal, l.calc.total_disbursed,
      l.interest_type, l.interest_type === 'compound' ? l.compounding : '',
      l.calc.current_rate, l.calc.current_rate_unit === 'pm' ? '% p.m.' : '% p.a.',
      l.calc.total_interest_accrued, l.calc.total_interest_paid, l.calc.total_principal_paid,
      l.calc.outstanding_principal, l.calc.outstanding_interest, l.calc.total_outstanding,
      l.calc.days_overdue, l.collateral, l.notes
    ]);
    return sendCSV(res, `byajkhata-loans-${asOf}.csv`, headers, rows);
  }

  if (p === '/api/export/payments.csv' && method === 'GET') {
    const rowsData = db.prepare(`
      SELECT py.*, l.loan_code, l.direction, p.name AS party_name
      FROM payments py JOIN loans l ON l.id = py.loan_id JOIN parties p ON p.id = l.party_id
      ORDER BY py.date DESC, py.id DESC
    `).all();
    const headers = [
      'Receipt No', 'Date', 'Loan Code', 'Direction', 'Party',
      'Total Amount (₹)', 'Interest Paid (₹)', 'Principal Paid (₹)',
      'Payment Mode', 'Reference No', 'Notes'
    ];
    const rows = rowsData.map((r) => [
      r.receipt_no, r.date, r.loan_code, r.direction === 'lent' ? 'Received (Lent)' : 'Paid (Borrowed)',
      r.party_name, r.total_amount, r.interest_paid, r.principal_paid,
      r.payment_mode, r.reference_no, r.notes
    ]);
    return sendCSV(res, `byajkhata-payments-${todayISO()}.csv`, headers, rows);
  }

  if (p === '/api/export/parties.csv' && method === 'GET') {
    const parties = db.prepare('SELECT * FROM parties ORDER BY name COLLATE NOCASE ASC').all();
    const loans = getAllEnrichedLoans(asOf);
    const map = new Map();
    for (const pt of parties) {
      map.set(pt.id, { ...pt, lentOut: 0, borOut: 0, lentInt: 0, borInt: 0 });
    }
    for (const l of loans) {
      const m = map.get(l.party_id);
      if (!m || l.status !== 'active') continue;
      if (l.direction === 'lent') {
        m.lentOut += l.calc.total_outstanding;
        m.lentInt += l.calc.outstanding_interest;
      } else {
        m.borOut += l.calc.total_outstanding;
        m.borInt += l.calc.outstanding_interest;
      }
    }
    const headers = ['Party Name', 'Type', 'Phone', 'Email', 'City', 'Address', 'ID Proof', 'Lent Receivable (₹)', 'Lent Interest Due (₹)', 'Borrowed Payable (₹)', 'Borrowed Interest Due (₹)', 'Net Balance (₹)', 'Notes'];
    const rows = Array.from(map.values()).map((pt) => [
      pt.name, pt.party_type, pt.phone, pt.email, pt.city, pt.address, pt.id_proof,
      round2(pt.lentOut), round2(pt.lentInt), round2(pt.borOut), round2(pt.borInt),
      round2(pt.lentOut - pt.borOut), pt.notes
    ]);
    return sendCSV(res, `byajkhata-parties-${asOf}.csv`, headers, rows);
  }

  const loanCsvMatch = /^\/api\/export\/loan\/(\d+)\.csv$/.exec(p);
  if (loanCsvMatch && method === 'GET') {
    const loanId = Number(loanCsvMatch[1]);
    const row = db.prepare(`
      SELECT l.*, p.name AS party_name, p.phone AS party_phone
      FROM loans l JOIN parties p ON p.id = l.party_id WHERE l.id = ?
    `).get(loanId);
    if (!row) return sendJSON(res, 404, { error: 'Loan not found.' });
    const enriched = enrichLoan(row, asOf, true);
    const headers = ['Date / Range', 'Event', 'Description', 'Days', 'Base (₹)', 'Rate', 'Interest Delta (₹)', 'Principal Delta (₹)', 'Balance After (₹)'];
    const rows = enriched.calc.breakdown.map((b) => [
      b.from_date ? `${b.from_date} to ${b.to_date}` : b.date,
      b.type, b.description, b.days || '', b.base,
      `${b.rate}% ${b.rate_unit === 'pm' ? 'p.m.' : 'p.a.'}`,
      b.interest_delta, b.principal_delta, b.balance_after
    ]);
    return sendCSV(res, `byajkhata-${row.loan_code}-statement.csv`, headers, rows);
  }

  // ---- Settings ----
  if (p === '/api/settings' && method === 'GET') {
    return sendJSON(res, 200, { settings: getSettings(), db_path: DB_PATH });
  }

  if (p === '/api/settings' && method === 'PUT') {
    const body = await readBody(req);
    const updated = updateSettings(body);
    return sendJSON(res, 200, { settings: updated });
  }

  // ---- Backup & Restore ----
  if (p === '/api/backup' && method === 'GET') {
    const snapshot = exportBackup();
    res.writeHead(200, {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Disposition': `attachment; filename="byajkhata-backup-${todayISO()}.json"`,
      'Cache-Control': 'no-store'
    });
    res.end(JSON.stringify(snapshot, null, 2));
    return;
  }

  if (p === '/api/restore' && method === 'POST') {
    const body = await readBody(req);
    const result = restoreBackup(body);
    return sendJSON(res, 200, { ok: true, restored: result });
  }

  if (p === '/api/sample-data' && method === 'POST') {
    loadSampleData();
    return sendJSON(res, 201, { ok: true });
  }

  if (p === '/api/health' && method === 'GET') {
    return sendJSON(res, 200, { ok: true, today: todayISO() });
  }

  return sendJSON(res, 404, { error: 'API endpoint not found.' });
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    if (url.pathname.startsWith('/api/')) {
      await handleAPI(req, res, url);
    } else {
      serveStatic(url.pathname, res);
    }
  } catch (err) {
    console.error('[Server Error]', err);
    if (!res.headersSent) {
      sendJSON(res, 400, { error: err.message || 'Internal server error' });
    }
  }
});

if (require.main === module) {
  server.listen(PORT, '127.0.0.1', () => {
    console.log(`\n  ByajKhata Lending & Borrowing Ledger`);
    console.log(`  Open in browser: http://localhost:${PORT}`);
    console.log(`  SQLite Database: ${DB_PATH}\n`);
  });
}

module.exports = server;
