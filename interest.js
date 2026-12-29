'use strict';

const MS_PER_DAY = 86400000;

function round2(n) {
  return Math.round((Number(n) + Number.EPSILON) * 100) / 100;
}

function parseUTCDate(dateStr) {
  if (!dateStr || typeof dateStr !== 'string') {
    throw new Error(`Invalid date string: ${dateStr}`);
  }
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(dateStr.trim());
  if (!m) {
    throw new Error(`Date must be in YYYY-MM-DD format: ${dateStr}`);
  }
  return Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
}

function formatUTCDate(ms) {
  const d = new Date(ms);
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function todayISO() {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const day = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function addMonthsUTC(startMs, monthsToAdd) {
  const d = new Date(startMs);
  const startDay = d.getUTCDate();
  const targetYear = d.getUTCFullYear() + Math.floor((d.getUTCMonth() + monthsToAdd) / 12);
  const targetMonth = ((d.getUTCMonth() + monthsToAdd) % 12 + 12) % 12;
  const maxDay = new Date(Date.UTC(targetYear, targetMonth + 1, 0)).getUTCDate();
  return Date.UTC(targetYear, targetMonth, Math.min(startDay, maxDay));
}

function diffDays(msA, msB) {
  return Math.round((msB - msA) / MS_PER_DAY);
}

function compoundingMonths(compounding) {
  switch (compounding) {
    case 'quarterly': return 3;
    case 'half_yearly': return 6;
    case 'yearly': return 12;
    case 'monthly':
    default: return 1;
  }
}

/**
 * Compute segment interest for [segStart, segEnd] given an active rate and
 * the enclosing calendar cycle [cycleStart, cycleEnd] of length `cycleLenMonths`.
 */
function segmentInterestAmount({
  base,
  rate,
  rateUnit,
  dayCount,
  segStartMs,
  segEndMs,
  cycleStartMs,
  cycleEndMs,
  cycleLenMonths
}) {
  if (base <= 0 || rate <= 0 || segEndMs <= segStartMs) return 0;

  const days = diffDays(segStartMs, segEndMs);
  if (days <= 0) return 0;

  const dailyRate = rateUnit === 'pm'
    ? (rate / 100) / 30
    : (rate / 100) / 365;
  return base * dailyRate * days;
}

/**
 * Build enclosing cycle boundaries for any timestamp `ms` >= `startMs`.
 */
function findCycle(startMs, cycleLenMonths, ms) {
  const startDate = new Date(startMs);
  const curDate = new Date(ms);
  const monthDiff = (curDate.getUTCFullYear() - startDate.getUTCFullYear()) * 12 +
    (curDate.getUTCMonth() - startDate.getUTCMonth());
  let k = Math.max(0, Math.floor(monthDiff / cycleLenMonths));

  while (addMonthsUTC(startMs, (k + 1) * cycleLenMonths) <= ms) {
    k += 1;
  }
  while (k > 0 && addMonthsUTC(startMs, k * cycleLenMonths) > ms) {
    k -= 1;
  }
  return {
    index: k,
    startMs: addMonthsUTC(startMs, k * cycleLenMonths),
    endMs: addMonthsUTC(startMs, (k + 1) * cycleLenMonths)
  };
}

/**
 * Calculate exact loan balances, variable-rate accrual, compounding rollovers,
 * and a transparent segment-by-segment breakdown up to `asOfDate`.
 */
function calculateLoan({
  loan,
  rateChanges = [],
  disbursements = [],
  payments = [],
  asOfDate = todayISO()
}) {
  const startMs = parseUTCDate(loan.start_date);
  const effectiveAsOfStr = loan.status === 'closed' && loan.closed_date
    ? (asOfDate < loan.closed_date ? asOfDate : loan.closed_date)
    : asOfDate;
  const endMs = parseUTCDate(effectiveAsOfStr);

  const isCompound = loan.interest_type === 'compound';
  const dayCount = 'actual'; // Standardized: days/30 for p.m., days/365 for p.a.
  // For simple interest with calendar convention, step by monthly cycle (or yearly if p.a. & no sub-splits)
  // Using 1 month for pm and 12 months for pa guarantees exact whole-month (pm) and whole-year (pa) numbers.
  const periodMonths = isCompound
    ? compoundingMonths(loan.compounding)
    : (loan.rate_unit === 'pm' ? 1 : 12);

  // Collect all relevant event dates strictly within (startMs, endMs]
  const dateSet = new Set();

  // Always check cycle boundaries inside (startMs, endMs]
  let k = 1;
  while (true) {
    const bMs = addMonthsUTC(startMs, k * periodMonths);
    if (bMs > endMs) break;
    dateSet.add(bMs);
    k += 1;
  }

  // Group events by timestamp
  const rateChangesByMs = new Map();
  let initialRate = Number(loan.rate);
  let initialRateUnit = loan.rate_unit;

  const sortedRates = [...rateChanges].sort((a, b) => {
    const da = parseUTCDate(a.effective_date);
    const db = parseUTCDate(b.effective_date);
    if (da !== db) return da - db;
    return (a.id || 0) - (b.id || 0);
  });

  for (const rc of sortedRates) {
    const ms = parseUTCDate(rc.effective_date);
    if (ms <= startMs) {
      initialRate = Number(rc.rate);
      initialRateUnit = rc.rate_unit;
    } else if (ms <= endMs) {
      dateSet.add(ms);
      if (!rateChangesByMs.has(ms)) rateChangesByMs.set(ms, []);
      rateChangesByMs.get(ms).push(rc);
    }
  }

  const disbursementsByMs = new Map();
  let totalDisbursed = Number(loan.principal);
  let initialPrincipal = Number(loan.principal);

  const sortedDisb = [...disbursements].sort((a, b) => {
    const da = parseUTCDate(a.date);
    const db = parseUTCDate(b.date);
    if (da !== db) return da - db;
    return (a.id || 0) - (b.id || 0);
  });

  for (const d of sortedDisb) {
    const ms = parseUTCDate(d.date);
    if (ms <= startMs) {
      initialPrincipal += Number(d.amount);
      totalDisbursed += Number(d.amount);
    } else if (ms <= endMs) {
      dateSet.add(ms);
      if (!disbursementsByMs.has(ms)) disbursementsByMs.set(ms, []);
      disbursementsByMs.get(ms).push(d);
    }
  }

  const paymentsByMs = new Map();
  const sortedPayments = [...payments].sort((a, b) => {
    const da = parseUTCDate(a.date);
    const db = parseUTCDate(b.date);
    if (da !== db) return da - db;
    return (a.id || 0) - (b.id || 0);
  });

  for (const p of sortedPayments) {
    const ms = parseUTCDate(p.date);
    if (ms <= endMs) {
      dateSet.add(ms);
      if (!paymentsByMs.has(ms)) paymentsByMs.set(ms, []);
      paymentsByMs.get(ms).push(p);
    }
  }

  // Always include endMs if after startMs
  if (endMs > startMs) {
    dateSet.add(endMs);
  }

  const eventDates = Array.from(dateSet).sort((a, b) => a - b);

  // Set of compounding boundaries (only used when compound)
  const compoundingBoundarySet = new Set();
  if (isCompound) {
    let ck = 1;
    while (true) {
      const bMs = addMonthsUTC(startMs, ck * periodMonths);
      if (bMs > endMs) break;
      compoundingBoundarySet.add(bMs);
      ck += 1;
    }
  }

  let curRate = initialRate;
  let curRateUnit = initialRateUnit;
  let principal = initialPrincipal;
  let capitalizedInterest = 0; // unpaid interest rolled into compounding base
  let cycleInterest = 0;       // unpaid interest accrued in current cycle
  let totalInterestAccrued = 0;
  let totalInterestPaid = 0;
  let totalPrincipalPaid = 0;
  let totalPaid = 0;
  let cursorMs = startMs;

  const breakdown = [];

  // Process any payments dated on or before startMs
  const earlyPayments = [];
  for (const [ms, list] of paymentsByMs.entries()) {
    if (ms <= startMs) {
      earlyPayments.push(...list);
    }
  }
  for (const p of earlyPayments) {
    const intP = Number(p.interest_paid || 0);
    const priP = Number(p.principal_paid || 0);
    const totP = Number(p.total_amount ?? (intP + priP));
    principal = Math.max(0, principal - priP);
    totalInterestPaid += intP;
    totalPrincipalPaid += priP;
    totalPaid += totP;
    breakdown.push({
      type: 'payment',
      date: formatUTCDate(startMs),
      description: `Payment ${p.receipt_no || ''} (${p.payment_mode || 'Cash'}) — Interest: ${round2(intP)}, Principal: ${round2(priP)}`,
      days: 0,
      base: round2(principal),
      rate: curRate,
      rate_unit: curRateUnit,
      interest_delta: -round2(intP),
      principal_delta: -round2(priP),
      balance_after: round2(principal + capitalizedInterest + cycleInterest)
    });
  }

  for (const evMs of eventDates) {
    if (evMs <= startMs) continue;

    // 1. Accrue interest over [cursorMs, evMs]
    if (evMs > cursorMs) {
      const cycle = findCycle(startMs, periodMonths, cursorMs);
      // If active rate is simple and its unit changed from initial, ensure cycle matches unit cleanly
      const segCycleMonths = isCompound
        ? periodMonths
        : (curRateUnit === 'pm' ? 1 : 12);
      const activeCycle = isCompound
        ? cycle
        : findCycle(startMs, segCycleMonths, cursorMs);

      const base = Math.max(0, principal) + (isCompound ? Math.max(0, capitalizedInterest) : 0);
      const days = diffDays(cursorMs, evMs);

      const segInt = segmentInterestAmount({
        base,
        rate: curRate,
        rateUnit: curRateUnit,
        dayCount,
        segStartMs: cursorMs,
        segEndMs: evMs,
        cycleStartMs: activeCycle.startMs,
        cycleEndMs: activeCycle.endMs,
        cycleLenMonths: segCycleMonths
      });

      if (days > 0) {
        cycleInterest += segInt;
        totalInterestAccrued += segInt;
        if (segInt > 0 || days > 0) {
          breakdown.push({
            type: 'accrual',
            from_date: formatUTCDate(cursorMs),
            to_date: formatUTCDate(evMs),
            date: formatUTCDate(evMs),
            description: `Interest accrual (${days} day${days === 1 ? '' : 's'})`,
            days,
            base: round2(base),
            rate: curRate,
            rate_unit: curRateUnit,
            interest_delta: round2(segInt),
            principal_delta: 0,
            balance_after: round2(principal + capitalizedInterest + cycleInterest)
          });
        }
      }
      cursorMs = evMs;
    }

    // 2. Apply compounding rollover BEFORE same-day rate change / top-up / payment?
    // Wait: if borrower pays interest ON the compounding due date, that interest
    // should NOT compound. So apply payments FIRST on that date, then capitalize
    // whatever unpaid cycleInterest remains!
    const sameDayPayments = paymentsByMs.get(evMs);
    if (sameDayPayments && sameDayPayments.length > 0) {
      for (const p of sameDayPayments) {
        const intP = Number(p.interest_paid || 0);
        const priP = Number(p.principal_paid || 0);
        const totP = Number(p.total_amount ?? (intP + priP));

        // Reduce cycleInterest first, then capitalizedInterest
        let remInt = intP;
        const fromCycle = Math.min(cycleInterest, remInt);
        cycleInterest -= fromCycle;
        remInt -= fromCycle;
        if (remInt > 0) {
          capitalizedInterest = Math.max(0, capitalizedInterest - remInt);
        }

        principal = Math.max(0, principal - priP);
        totalInterestPaid += intP;
        totalPrincipalPaid += priP;
        totalPaid += totP;

        breakdown.push({
          type: 'payment',
          date: formatUTCDate(evMs),
          receipt_no: p.receipt_no || '',
          payment_id: p.id,
          description: `Payment ${p.receipt_no || ''} (${p.payment_mode || 'Cash'})`,
          days: 0,
          base: round2(principal),
          rate: curRate,
          rate_unit: curRateUnit,
          interest_delta: -round2(intP),
          principal_delta: -round2(priP),
          balance_after: round2(principal + capitalizedInterest + cycleInterest)
        });
      }
    }

    // 3. Compounding capitalization of remaining unpaid cycle interest
    if (isCompound && compoundingBoundarySet.has(evMs) && cycleInterest > 0.0001) {
      const rolled = cycleInterest;
      capitalizedInterest += rolled;
      cycleInterest = 0;
      breakdown.push({
        type: 'compound',
        date: formatUTCDate(evMs),
        description: `Interest compounded (${loan.compounding.replace('_', '-')})`,
        days: 0,
        base: round2(principal + capitalizedInterest),
        rate: curRate,
        rate_unit: curRateUnit,
        interest_delta: 0,
        compounded_amount: round2(rolled),
        principal_delta: 0,
        balance_after: round2(principal + capitalizedInterest + cycleInterest)
      });
    }

    // 4. Additional disbursements / top-ups
    const sameDayDisb = disbursementsByMs.get(evMs);
    if (sameDayDisb && sameDayDisb.length > 0) {
      for (const d of sameDayDisb) {
        const amt = Number(d.amount);
        principal += amt;
        totalDisbursed += amt;
        breakdown.push({
          type: 'disbursement',
          date: formatUTCDate(evMs),
          description: `Top-up / Additional principal (${d.payment_mode || 'Cash'})${d.notes ? ` — ${d.notes}` : ''}`,
          days: 0,
          base: round2(principal),
          rate: curRate,
          rate_unit: curRateUnit,
          interest_delta: 0,
          principal_delta: round2(amt),
          balance_after: round2(principal + capitalizedInterest + cycleInterest)
        });
      }
    }

    // 5. Variable rate changes taking effect on evMs
    const sameDayRates = rateChangesByMs.get(evMs);
    if (sameDayRates && sameDayRates.length > 0) {
      for (const rc of sameDayRates) {
        const oldDesc = `${curRate}% ${curRateUnit === 'pm' ? 'p.m.' : 'p.a.'}`;
        curRate = Number(rc.rate);
        curRateUnit = rc.rate_unit;
        const newDesc = `${curRate}% ${curRateUnit === 'pm' ? 'p.m.' : 'p.a.'}`;
        breakdown.push({
          type: 'rate_change',
          date: formatUTCDate(evMs),
          description: `Rate changed: ${oldDesc} → ${newDesc}${rc.notes ? ` (${rc.notes})` : ''}`,
          days: 0,
          base: round2(principal + (isCompound ? capitalizedInterest : 0)),
          rate: curRate,
          rate_unit: curRateUnit,
          interest_delta: 0,
          principal_delta: 0,
          balance_after: round2(principal + capitalizedInterest + cycleInterest)
        });
      }
    }
  }

  const outstandingPrincipal = round2(Math.max(0, principal));
  const rawUnpaidInterest = totalInterestAccrued - totalInterestPaid;
  const outstandingInterest = round2(Math.max(0, rawUnpaidInterest));
  const totalOutstanding = round2(outstandingPrincipal + outstandingInterest);
  const totalDays = Math.max(0, diffDays(startMs, endMs));

  const todayMs = parseUTCDate(todayISO());
  let daysOverdue = 0;
  let daysUntilDue = null;
  let isOverdue = false;
  if (loan.status === 'active' && loan.due_date && totalOutstanding > 0.01) {
    const dueMs = parseUTCDate(loan.due_date);
    const diff = diffDays(todayMs, dueMs);
    daysUntilDue = diff;
    if (diff < 0) {
      isOverdue = true;
      daysOverdue = Math.abs(diff);
    }
  }

  return {
    as_of_date: effectiveAsOfStr,
    total_days: totalDays,
    current_rate: curRate,
    current_rate_unit: curRateUnit,
    total_disbursed: round2(totalDisbursed),
    total_interest_accrued: round2(totalInterestAccrued),
    total_interest_paid: round2(totalInterestPaid),
    total_principal_paid: round2(totalPrincipalPaid),
    total_paid: round2(totalPaid),
    outstanding_principal: outstandingPrincipal,
    outstanding_interest: outstandingInterest,
    capitalized_interest: round2(capitalizedInterest),
    uncompounded_cycle_interest: round2(cycleInterest),
    total_outstanding: totalOutstanding,
    is_overdue: isOverdue,
    days_overdue: daysOverdue,
    days_until_due: daysUntilDue,
    breakdown
  };
}

module.exports = {
  round2,
  parseUTCDate,
  formatUTCDate,
  todayISO,
  addMonthsUTC,
  diffDays,
  calculateLoan
};
