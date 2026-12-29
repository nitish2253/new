'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { calculateLoan } = require('../interest');

test('Simple interest per month (p.m.) uses days/30', () => {
  const loan = {
    start_date: '2025-01-01',
    principal: 100000,
    interest_type: 'simple',
    rate: 2,
    rate_unit: 'pm',
    compounding: 'monthly',
    status: 'active'
  };
  // 2025-01-01 to 2025-04-01 = 90 days => 100000 * (0.02/30) * 90 = 6000
  const res = calculateLoan({ loan, asOfDate: '2025-04-01' });
  assert.equal(res.total_days, 90);
  assert.equal(res.total_interest_accrued, 6000);
  assert.equal(res.total_outstanding, 106000);
});

test('Simple interest per annum (p.a.) uses days/365', () => {
  const loan = {
    start_date: '2025-01-01',
    principal: 250000,
    interest_type: 'simple',
    rate: 12,
    rate_unit: 'pa',
    compounding: 'yearly',
    status: 'active'
  };
  // 365 days at 12% p.a. = 30000
  const res = calculateLoan({ loan, asOfDate: '2026-01-01' });
  assert.equal(res.total_days, 365);
  assert.equal(res.total_interest_accrued, 30000);
  assert.equal(res.total_outstanding, 280000);
});

test('Single day-count enforced even if legacy record says calendar', () => {
  const loan = {
    start_date: '2025-01-01',
    principal: 100000,
    interest_type: 'simple',
    rate: 3,
    rate_unit: 'pm',
    day_count: 'calendar',
    status: 'active'
  };
  // 31 days (Jan 1 -> Feb 1) at 3% pm (days/30) = 3100, NOT 3000
  const res = calculateLoan({ loan, asOfDate: '2025-02-01' });
  assert.equal(res.total_days, 31);
  assert.equal(res.total_interest_accrued, 3100);
});

test('Compound interest yearly at 10% p.a. for 2 years (days/365)', () => {
  const loan = {
    start_date: '2025-01-01',
    principal: 100000,
    interest_type: 'compound',
    rate: 10,
    rate_unit: 'pa',
    compounding: 'yearly',
    status: 'active'
  };
  const res = calculateLoan({ loan, asOfDate: '2027-01-01' });
  assert.equal(res.total_interest_accrued, 21000);
  assert.equal(res.total_outstanding, 121000);
});

test('Compound interest monthly at 2% p.m. uses exact days/30 per cycle', () => {
  const loan = {
    start_date: '2025-01-01',
    principal: 100000,
    interest_type: 'compound',
    rate: 2,
    rate_unit: 'pm',
    compounding: 'monthly',
    status: 'active'
  };
  // Jan (31d): 100000 * (1 + 0.02*31/30) = 102066.6667
  // Feb (28d): * (1 + 0.02*28/30) = 103971.9111
  // Mar (31d): * (1 + 0.02*31/30) = 106120.6639 => 106120.66
  const res = calculateLoan({ loan, asOfDate: '2025-04-01' });
  assert.equal(res.total_interest_accrued, 6120.66);
  assert.equal(res.total_outstanding, 106120.66);
});

test('Paying accrued interest on compounding date prevents compounding', () => {
  const loan = {
    start_date: '2025-01-01',
    principal: 100000,
    interest_type: 'compound',
    rate: 3,
    rate_unit: 'pm',
    compounding: 'monthly',
    status: 'active'
  };
  // Jan 1 -> Feb 1 = 31 days => 3100; Feb 1 -> Mar 1 = 28 days => 2800
  const payments = [
    { id: 1, date: '2025-02-01', total_amount: 3100, interest_paid: 3100, principal_paid: 0, receipt_no: 'RCP-1' },
    { id: 2, date: '2025-03-01', total_amount: 2800, interest_paid: 2800, principal_paid: 0, receipt_no: 'RCP-2' }
  ];
  const res = calculateLoan({ loan, payments, asOfDate: '2025-03-01' });
  assert.equal(res.capitalized_interest, 0);
  assert.equal(res.outstanding_interest, 0);
  assert.equal(res.total_outstanding, 100000);
});

test('Variable interest rate change mid-loan (days/30)', () => {
  const loan = {
    start_date: '2025-01-01',
    principal: 100000,
    interest_type: 'simple',
    rate: 2,
    rate_unit: 'pm',
    compounding: 'monthly',
    status: 'active'
  };
  const rateChanges = [
    { id: 1, effective_date: '2025-01-31', rate: 3, rate_unit: 'pm', notes: 'Rate increased' }
  ];
  // 30 days at 2% = 2000, 30 days (Jan 31 -> Mar 2) at 3% = 3000 => 5000
  const res = calculateLoan({ loan, rateChanges, asOfDate: '2025-03-02' });
  assert.equal(res.total_interest_accrued, 5000);
  assert.equal(res.current_rate, 3);
  assert.equal(res.current_rate_unit, 'pm');
});

test('Partial repayment reduces principal for subsequent accrual (days/30)', () => {
  const loan = {
    start_date: '2025-01-01',
    principal: 100000,
    interest_type: 'simple',
    rate: 2,
    rate_unit: 'pm',
    compounding: 'monthly',
    status: 'active'
  };
  const payments = [
    { id: 1, date: '2025-01-31', total_amount: 52000, interest_paid: 2000, principal_paid: 50000, receipt_no: 'RCP-1' }
  ];
  // 30d on 100000 = 2000 (paid). 30d on 50000 = 1000 (unpaid).
  const res = calculateLoan({ loan, payments, asOfDate: '2025-03-02' });
  assert.equal(res.total_interest_accrued, 3000);
  assert.equal(res.outstanding_principal, 50000);
  assert.equal(res.outstanding_interest, 1000);
  assert.equal(res.total_outstanding, 51000);
});

test('Additional principal disbursement (top-up) increases accruing base (days/30)', () => {
  const loan = {
    start_date: '2025-01-01',
    principal: 100000,
    interest_type: 'simple',
    rate: 2,
    rate_unit: 'pm',
    compounding: 'monthly',
    status: 'active'
  };
  const disbursements = [
    { id: 1, date: '2025-01-31', amount: 50000, payment_mode: 'UPI' }
  ];
  // 30d on 100000 = 2000. 30d on 150000 = 3000 => 5000
  const res = calculateLoan({ loan, disbursements, asOfDate: '2025-03-02' });
  assert.equal(res.total_disbursed, 150000);
  assert.equal(res.total_interest_accrued, 5000);
  assert.equal(res.total_outstanding, 155000);
});
