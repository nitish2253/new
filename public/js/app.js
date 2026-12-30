import { api } from './api.js';
import {
  buildReminderMessage,
  closeModal,
  escapeHtml,
  formatDate,
  formatINR,
  formatRate,
  openModal,
  toast,
  todayISO
} from './utils.js';
import {
  printLoanStatement,
  printPartyStatement,
  printPaymentReceipt
} from './print.js';

const state = {
  view: 'dashboard',
  asOf: todayISO(),
  settings: {},
  dbPath: '',
  partiesCache: [],
  selectedLoanId: null,
  selectedPartyId: null,
  loanFilters: { direction: 'all', status: 'active', search: '' },
  partySearch: ''
};

// ---- Helpers ----
function setPageMeta(title) {
  document.getElementById('page-title').textContent = title;
  document.getElementById('topbar-as-of-pill').textContent = `As of ${formatDate(state.asOf)}`;
}

function updateReminderBadge(count) {
  const badge = document.getElementById('nav-reminder-badge');
  if (count > 0) {
    badge.textContent = String(count);
    badge.hidden = false;
  } else {
    badge.hidden = true;
  }
}

function highlightNav(view) {
  const mapped = view === 'loan-detail' ? 'loans' : view === 'party-detail' ? 'parties' : view;
  document.querySelectorAll('.nav-item').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.view === mapped);
  });
}

async function ensurePartiesCache() {
  const res = await api.getParties(state.asOf);
  state.partiesCache = res.parties || [];
  return state.partiesCache;
}

function loanStatusBadge(loan) {
  if (loan.status === 'closed') return '<span class="badge badge-closed">Closed</span>';
  if (loan.calc.is_overdue) return `<span class="badge badge-overdue">Overdue ${loan.calc.days_overdue}d</span>`;
  const remDays = Number(state.settings.reminder_days || 14);
  if (loan.calc.days_until_due !== null && loan.calc.days_until_due >= 0 && loan.calc.days_until_due <= remDays) {
    return loan.calc.days_until_due === 0
      ? '<span class="badge badge-due-soon">Due Today</span>'
      : `<span class="badge badge-due-soon">Due ${loan.calc.days_until_due}d</span>`;
  }
  return '<span class="badge badge-active">Active</span>';
}

function directionBadge(direction) {
  return direction === 'lent'
    ? '<span class="badge badge-lent">Lent</span>'
    : '<span class="badge badge-borrowed">Borrowed</span>';
}

// ---- Navigation ----
async function navigate(view, opts = {}) {
  state.view = view;
  if (opts.loanId !== undefined) state.selectedLoanId = opts.loanId;
  if (opts.partyId !== undefined) state.selectedPartyId = opts.partyId;
  if (opts.loanFilters) state.loanFilters = { ...state.loanFilters, ...opts.loanFilters };

  document.getElementById('sidebar').classList.remove('open');
  highlightNav(view);

  const container = document.getElementById('view-container');
  container.innerHTML = '<div class="loading-state">Loading...</div>';

  try {
    switch (view) {
      case 'dashboard': await renderHome(container); break;
      case 'loans': await renderLoans(container); break;
      case 'loan-detail': await renderLoanDetail(container, state.selectedLoanId); break;
      case 'parties': await renderParties(container); break;
      case 'party-detail': await renderPartyDetail(container, state.selectedPartyId); break;
      case 'settings': await renderSettings(container); break;
      default: await renderHome(container);
    }
  } catch (err) {
    console.error(err);
    container.innerHTML = `<div class="banner danger"><div><div class="banner-title">Something went wrong</div><div class="banner-text">${escapeHtml(err.message)}</div></div></div>`;
  }
}

// ---- 1. Home ----
async function renderHome(container) {
  setPageMeta('Home');
  const data = await api.dashboard(state.asOf);
  const s = data.summary;
  updateReminderBadge(s.overdue_count);

  const alerts = [...data.overdue_loans, ...data.upcoming_loans].slice(0, 6);
  const alertHtml = alerts.length ? `
    <div class="card mt-3">
      <div class="card-header">
        <h3 class="card-title">Due &amp; Overdue (${data.overdue_loans.length + data.upcoming_loans.length})</h3>
        <button class="btn btn-outline btn-xs" id="btn-view-overdue">View All</button>
      </div>
      <div>
        ${alerts.map((l) => `
          <div class="simple-row">
            <div>
              <a href="#" data-open-loan="${l.id}" class="fw-600" style="color:inherit;text-decoration:none;">${escapeHtml(l.party_name)}</a>
              <span class="text-faint" style="font-size:12px;"> · ${escapeHtml(l.loan_code)}</span>
              <div style="font-size:12px;color:#5a6a65;margin-top:2px;">
                ${directionBadge(l.direction)} ${loanStatusBadge(l)} · Due ${escapeHtml(formatDate(l.due_date))}
              </div>
            </div>
            <div class="filter-group">
              <span class="money fw-700">${formatINR(l.calc.total_outstanding)}</span>
              <button class="btn btn-outline btn-xs" data-copy-loan="${l.id}">Remind</button>
              <button class="btn btn-soft-emerald btn-xs" data-pay-loan="${l.id}">Pay</button>
            </div>
          </div>
        `).join('')}
      </div>
    </div>
  ` : '';

  const recentRows = data.recent_payments.length ? data.recent_payments.slice(0, 6).map((py) => `
    <tr class="clickable" data-open-loan="${py.loan_id}">
      <td>${escapeHtml(formatDate(py.date))}</td>
      <td><div class="fw-600">${escapeHtml(py.party_name)}</div><div class="text-faint" style="font-size:11.5px;">${escapeHtml(py.loan_code)} · ${escapeHtml(py.receipt_no)}</div></td>
      <td>${py.direction === 'lent' ? '<span class="badge badge-lent">Received</span>' : '<span class="badge badge-borrowed">Paid</span>'}</td>
      <td class="text-right money fw-700">${formatINR(py.total_amount)}</td>
    </tr>
  `).join('') : '<tr><td colspan="4" class="empty-state" style="padding:26px;">No payments yet</td></tr>';

  container.innerHTML = `
    <div class="big-kpi-grid">
      <div class="big-kpi lent">
        <div class="big-kpi-label">To Receive (Lent)</div>
        <div class="big-kpi-value text-emerald">${formatINR(s.total_lent_outstanding)}</div>
        <div class="big-kpi-sub">${s.active_lent_count} active · Int: ${formatINR(s.total_lent_interest, false)}</div>
      </div>
      <div class="big-kpi borrowed">
        <div class="big-kpi-label">To Pay (Borrowed)</div>
        <div class="big-kpi-value text-terracotta">${formatINR(s.total_borrowed_outstanding)}</div>
        <div class="big-kpi-sub">${s.active_borrowed_count} active · Int: ${formatINR(s.total_borrowed_interest, false)}</div>
      </div>
      <div class="big-kpi net">
        <div class="big-kpi-label">Net Balance</div>
        <div class="big-kpi-value ${s.net_position >= 0 ? 'text-emerald' : 'text-terracotta'}">${formatINR(s.net_position)}</div>
        <div class="big-kpi-sub">${s.net_position >= 0 ? 'Overall receivable' : 'Overall payable'}</div>
      </div>
    </div>

    ${alertHtml}

    <div class="card mt-3">
      <div class="card-header">
        <h3 class="card-title">Recent Payments</h3>
        <button class="btn btn-outline btn-xs" id="btn-home-loans">All Loans</button>
      </div>
      <div class="table-wrap">
        <table class="data-table">
          <thead>
            <tr><th>Date</th><th>Party / Ref</th><th>Type</th><th class="text-right">Amount</th></tr>
          </thead>
          <tbody>${recentRows}</tbody>
        </table>
      </div>
    </div>
  `;

  container.querySelector('#btn-home-loans')?.addEventListener('click', () => navigate('loans'));
  container.querySelector('#btn-view-overdue')?.addEventListener('click', () => {
    navigate('loans', { loanFilters: { direction: 'all', status: 'overdue', search: '' } });
  });
  container.querySelectorAll('[data-copy-loan]').forEach((btn) => {
    btn.addEventListener('click', async (e) => {
      e.stopPropagation();
      const loan = alerts.find((x) => x.id === Number(btn.dataset.copyLoan));
      if (loan) copyReminder(loan);
    });
  });
  wireLoanLinks(container);
}

// ---- 2. Loans ----
async function renderLoans(container) {
  setPageMeta('Loans');
  const res = await api.getLoans(state.asOf);
  const allLoans = res.loans || [];
  const f = state.loanFilters;

  const filtered = allLoans.filter((l) => {
    if (f.direction !== 'all' && l.direction !== f.direction) return false;
    if (f.status === 'active' && l.status !== 'active') return false;
    if (f.status === 'overdue' && !(l.status === 'active' && l.calc.is_overdue)) return false;
    if (f.status === 'closed' && l.status !== 'closed') return false;
    if (f.search) {
      const q = f.search.toLowerCase();
      if (!`${l.loan_code} ${l.party_name} ${l.party_phone} ${l.lender_name} ${l.notes}`.toLowerCase().includes(q)) return false;
    }
    return true;
  });

  const rows = filtered.length ? filtered.map((l) => `
    <tr class="clickable ${l.calc.is_overdue ? 'row-overdue' : ''}" data-open-loan="${l.id}">
      <td>
        <div class="fw-600">${escapeHtml(l.party_name)}</div>
        <div class="text-faint" style="font-size:11.5px;">${escapeHtml(l.loan_code)} · ${escapeHtml(formatDate(l.start_date))}</div>
      </td>
      <td>${escapeHtml(l.lender_name || 'Self')}</td>
      <td>${directionBadge(l.direction)}</td>
      <td>
        <span class="fw-600">${escapeHtml(formatRate(l.calc.current_rate, l.calc.current_rate_unit))}</span>
        <div class="text-faint" style="font-size:11px;">${l.interest_type === 'compound' ? `Compound (${l.compounding.replace('_', '-')})` : 'Simple'}</div>
      </td>
      <td class="text-right money">${formatINR(l.calc.outstanding_principal, false)}</td>
      <td class="text-right money text-amber">${formatINR(l.calc.outstanding_interest)}</td>
      <td class="text-right money fw-700 ${l.direction === 'lent' ? 'text-emerald' : 'text-terracotta'}">${formatINR(l.calc.total_outstanding)}</td>
      <td>${loanStatusBadge(l)}</td>
      <td class="text-right">
        ${l.status === 'active' ? `<button class="btn btn-soft-emerald btn-xs" data-pay-loan="${l.id}">Pay</button>` : ''}
      </td>
    </tr>
  `).join('') : '<tr><td colspan="9" class="empty-state">No loans found.</td></tr>';

  container.innerHTML = `
    <div class="toolbar">
      <div class="filter-group">
        <div class="tabs-inline" id="dir-tabs">
          <button class="tab-btn ${f.direction === 'all' ? 'active' : ''}" data-dir="all">All</button>
          <button class="tab-btn ${f.direction === 'lent' ? 'active' : ''}" data-dir="lent">Lent</button>
          <button class="tab-btn ${f.direction === 'borrowed' ? 'active' : ''}" data-dir="borrowed">Borrowed</button>
        </div>
        <select id="loan-status-filter" style="width:auto;">
          <option value="active" ${f.status === 'active' ? 'selected' : ''}>Active</option>
          <option value="overdue" ${f.status === 'overdue' ? 'selected' : ''}>Overdue</option>
          <option value="closed" ${f.status === 'closed' ? 'selected' : ''}>Closed</option>
          <option value="all" ${f.status === 'all' ? 'selected' : ''}>All Status</option>
        </select>
        <input type="text" class="search-input" id="loan-search" placeholder="Search party or code..." value="${escapeHtml(f.search)}" />
      </div>
      <button class="btn btn-emerald btn-sm" id="btn-loans-new">+ New Loan</button>
    </div>

    <div class="card">
      <div class="table-wrap">
        <table class="data-table">
          <thead>
            <tr>
              <th>Party</th><th>Lender</th><th>Type</th><th>Rate</th>
              <th class="text-right">Principal</th><th class="text-right">Interest</th>
              <th class="text-right">Total Due</th><th>Status</th><th></th>
            </tr>
          </thead>
          <tbody>${rows}</tbody>
        </table>
      </div>
    </div>
  `;

  container.querySelectorAll('#dir-tabs .tab-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.loanFilters.direction = btn.dataset.dir;
      renderLoans(container);
    });
  });
  container.querySelector('#loan-status-filter').addEventListener('change', (e) => {
    state.loanFilters.status = e.target.value;
    renderLoans(container);
  });
  const searchEl = container.querySelector('#loan-search');
  searchEl.addEventListener('input', (e) => {
    state.loanFilters.search = e.target.value;
    clearTimeout(searchEl._t);
    searchEl._t = setTimeout(() => renderLoans(container), 180);
  });
  container.querySelector('#btn-loans-new').addEventListener('click', () => openLoanModal());
  wireLoanLinks(container);
}

// ---- 3. Loan Detail (Single clean view, no tabs) ----
async function renderLoanDetail(container, loanId) {
  const loan = await api.getLoan(loanId, state.asOf);
  const c = loan.calc;
  setPageMeta(`${loan.party_name} (${loan.loan_code})`);

  const payRows = loan.payments.length ? loan.payments.map((py) => `
    <tr>
      <td>${escapeHtml(formatDate(py.date))}</td>
      <td><span class="money fw-600">${escapeHtml(py.receipt_no)}</span> · ${escapeHtml(py.payment_mode)}</td>
      <td class="text-right money">${formatINR(py.interest_paid)}</td>
      <td class="text-right money">${formatINR(py.principal_paid)}</td>
      <td class="text-right money fw-700">${formatINR(py.total_amount)}</td>
      <td class="text-right">
        <button class="btn btn-outline btn-xs" data-print-pay="${py.id}">Receipt</button>
        <button class="btn btn-soft-danger btn-xs" data-del-pay="${py.id}">Del</button>
      </td>
    </tr>
  `).join('') : '<tr><td colspan="6" class="empty-state" style="padding:20px;">No payments yet.</td></tr>';

  const rateRows = loan.rate_changes.length ? loan.rate_changes.map((rc) => `
    <div class="simple-row">
      <div>
        <strong>${escapeHtml(formatRate(rc.rate, rc.rate_unit))}</strong>
        <span class="text-muted"> from ${escapeHtml(formatDate(rc.effective_date))}</span>
        ${rc.notes ? `<span class="text-faint"> — ${escapeHtml(rc.notes)}</span>` : ''}
      </div>
      <button class="btn btn-soft-danger btn-xs" data-del-rate="${rc.id}">Remove</button>
    </div>
  `).join('') : '';

  const breakdownRows = (c.breakdown || []).map((b) => `
    <tr>
      <td style="white-space:nowrap;">${escapeHtml(b.from_date ? `${formatDate(b.from_date)} → ${formatDate(b.to_date)}` : formatDate(b.date))}</td>
      <td>${escapeHtml(b.description)}${b.compounded_amount ? ` (+${formatINR(b.compounded_amount)})` : ''}</td>
      <td class="text-right num">${b.days || '—'}</td>
      <td class="text-right money">${formatINR(b.base)}</td>
      <td class="text-right">${escapeHtml(formatRate(b.rate, b.rate_unit))}</td>
      <td class="text-right money">${b.interest_delta ? formatINR(b.interest_delta) : '—'}</td>
      <td class="text-right money fw-700">${formatINR(b.balance_after)}</td>
    </tr>
  `).join('');

  container.innerHTML = `
    <div class="detail-header">
      <div>
        <button class="back-link" id="btn-back-loans">← Back to Loans</button>
        <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
          <h2 style="margin:0;font-size:21px;"><a href="#" id="link-party-detail" style="color:inherit;text-decoration:none;">${escapeHtml(loan.party_name)}</a></h2>
          ${directionBadge(loan.direction)}
          ${loanStatusBadge(loan)}
        </div>
        <div class="text-muted" style="font-size:12.5px;margin-top:4px;">
          ${escapeHtml(loan.loan_code)} · Lender: <strong>${escapeHtml(loan.lender_name || 'Self')}</strong> · Started ${escapeHtml(formatDate(loan.start_date))}${loan.due_date ? ` · Due ${escapeHtml(formatDate(loan.due_date))}` : ''} ·
          ${escapeHtml(formatRate(c.current_rate, c.current_rate_unit))} ${loan.interest_type === 'compound' ? `Compound (${loan.compounding.replace('_', '-')})` : 'Simple'}
          (${c.current_rate_unit === 'pa' ? 'Days/365' : 'Days/30'})
        </div>
      </div>
      <div class="filter-group">
        ${loan.status === 'active' ? '<button class="btn btn-emerald btn-sm" id="btn-detail-pay">+ Record Payment</button>' : ''}
        <button class="btn btn-outline btn-sm" id="btn-detail-rate">Change Rate</button>
        <button class="btn btn-outline btn-sm" id="btn-detail-print">Print</button>
        ${loan.status === 'active' ? '<button class="btn btn-outline btn-sm" id="btn-detail-remind">Remind</button>' : ''}
        <button class="btn btn-outline btn-sm" id="btn-detail-edit">Edit</button>
        ${loan.status === 'active'
          ? '<button class="btn btn-outline btn-sm" id="btn-detail-close">Close</button>'
          : '<button class="btn btn-outline btn-sm" id="btn-detail-reopen">Reopen</button>'}
        <button class="btn btn-soft-danger btn-sm" id="btn-detail-delete">Delete</button>
      </div>
    </div>

    <div class="big-kpi-grid">
      <div class="big-kpi ${loan.direction}">
        <div class="big-kpi-label">Total Due (${c.total_days} days)</div>
        <div class="big-kpi-value ${loan.direction === 'lent' ? 'text-emerald' : 'text-terracotta'}">${formatINR(c.total_outstanding)}</div>
        <div class="big-kpi-sub">Total paid: ${formatINR(c.total_paid)}</div>
      </div>
      <div class="big-kpi">
        <div class="big-kpi-label">Principal Due</div>
        <div class="big-kpi-value">${formatINR(c.outstanding_principal)}</div>
        <div class="big-kpi-sub">Original: ${formatINR(loan.principal, false)}</div>
      </div>
      <div class="big-kpi borrowed">
        <div class="big-kpi-label">Interest Due</div>
        <div class="big-kpi-value text-amber">${formatINR(c.outstanding_interest)}</div>
        <div class="big-kpi-sub">Accrued: ${formatINR(c.total_interest_accrued, false)}</div>
      </div>
    </div>

    <!-- Payments -->
    <div class="card mt-3">
      <div class="card-header">
        <h3 class="card-title">Payments (${loan.payments.length})</h3>
        ${loan.status === 'active' ? '<button class="btn btn-emerald btn-xs" id="btn-pay-inline">+ Pay</button>' : ''}
      </div>
      <div class="table-wrap">
        <table class="data-table">
          <thead>
            <tr>
              <th>Date</th><th>Receipt / Mode</th>
              <th class="text-right">Interest</th><th class="text-right">Principal</th>
              <th class="text-right">Total</th><th class="text-right">Actions</th>
            </tr>
          </thead>
          <tbody>${payRows}</tbody>
        </table>
      </div>
    </div>

    <!-- Rate Changes (only shown if any exist, or add via button above) -->
    ${rateRows ? `
      <div class="card mt-3">
        <div class="card-header">
          <h3 class="card-title">Variable Rate Changes</h3>
          <button class="btn btn-outline btn-xs" id="btn-rate-inline">+ Change Rate</button>
        </div>
        <div>
          <div class="simple-row" style="background:var(--surface-alt);font-size:12.5px;">
            <span>Initial rate: <strong>${escapeHtml(formatRate(loan.rate, loan.rate_unit))}</strong> from ${escapeHtml(formatDate(loan.start_date))}</span>
          </div>
          ${rateRows}
        </div>
      </div>
    ` : ''}

    <!-- Collapsible Interest Calculation -->
    <details class="card mt-3">
      <summary class="card-header">
        <h3 class="card-title">▸ View Interest Calculation Breakdown (${c.total_days} days)</h3>
        <span class="text-faint" style="font-size:12px;">Click to expand</span>
      </summary>
      <div class="table-wrap">
        <table class="data-table">
          <thead>
            <tr>
              <th>Period</th><th>Event</th><th class="text-right">Days</th>
              <th class="text-right">Base</th><th class="text-right">Rate</th>
              <th class="text-right">Int. Δ</th><th class="text-right">Balance</th>
            </tr>
          </thead>
          <tbody>${breakdownRows || '<tr><td colspan="7" class="empty-state">No entries yet.</td></tr>'}</tbody>
        </table>
      </div>
    </details>
  `;

  container.querySelector('#btn-back-loans').addEventListener('click', () => navigate('loans'));
  container.querySelector('#link-party-detail').addEventListener('click', (e) => {
    e.preventDefault();
    navigate('party-detail', { partyId: loan.party_id });
  });
  container.querySelector('#btn-detail-pay')?.addEventListener('click', () => openPaymentModal(loan));
  container.querySelector('#btn-pay-inline')?.addEventListener('click', () => openPaymentModal(loan));
  container.querySelector('#btn-detail-rate').addEventListener('click', () => openRateChangeModal(loan));
  container.querySelector('#btn-rate-inline')?.addEventListener('click', () => openRateChangeModal(loan));
  container.querySelector('#btn-detail-print').addEventListener('click', () => printLoanStatement(loan, state.settings));
  container.querySelector('#btn-detail-remind')?.addEventListener('click', () => copyReminder(loan));
  container.querySelector('#btn-detail-edit').addEventListener('click', () => openLoanModal(loan));

  container.querySelector('#btn-detail-close')?.addEventListener('click', async () => {
    if (!confirm(`Mark ${loan.loan_code} as closed?`)) return;
    await api.updateLoan(loan.id, { status: 'closed', closed_date: state.asOf });
    toast('Loan closed');
    renderLoanDetail(container, loanId);
  });
  container.querySelector('#btn-detail-reopen')?.addEventListener('click', async () => {
    await api.updateLoan(loan.id, { status: 'active' });
    toast('Loan reopened');
    renderLoanDetail(container, loanId);
  });
  container.querySelector('#btn-detail-delete').addEventListener('click', async () => {
    if (!confirm(`Delete ${loan.loan_code} and all its payments?`)) return;
    await api.deleteLoan(loan.id);
    toast('Loan deleted');
    navigate('loans');
  });

  container.querySelectorAll('[data-print-pay]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const py = loan.payments.find((x) => x.id === Number(btn.dataset.printPay));
      if (py) printPaymentReceipt(py, loan, state.settings);
    });
  });
  container.querySelectorAll('[data-del-pay]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      if (!confirm('Delete this payment?')) return;
      await api.deletePayment(Number(btn.dataset.delPay));
      toast('Payment deleted');
      renderLoanDetail(container, loanId);
    });
  });
  container.querySelectorAll('[data-del-rate]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      if (!confirm('Remove this rate change?')) return;
      await api.deleteRateChange(Number(btn.dataset.delRate));
      toast('Rate change removed');
      renderLoanDetail(container, loanId);
    });
  });
}

// ---- 4. Parties ----
async function renderParties(container) {
  setPageMeta('Parties');
  const res = await api.getParties(state.asOf);
  const all = res.parties || [];
  state.partiesCache = all;
  const q = state.partySearch.toLowerCase();
  const filtered = all.filter((pt) => {
    if (q && !`${pt.name} ${pt.phone} ${pt.city}`.toLowerCase().includes(q)) return false;
    return true;
  });

  const rows = filtered.length ? filtered.map((pt) => `
    <tr class="clickable" data-open-party="${pt.id}">
      <td>
        <div class="fw-600">${escapeHtml(pt.name)}</div>
        ${pt.phone || pt.city ? `<div class="text-faint" style="font-size:11.5px;">${escapeHtml([pt.phone, pt.city].filter(Boolean).join(' · '))}</div>` : ''}
      </td>
      <td class="text-right money text-emerald">${pt.lent_outstanding > 0 ? formatINR(pt.lent_outstanding) : '—'}</td>
      <td class="text-right money text-terracotta">${pt.borrowed_outstanding > 0 ? formatINR(pt.borrowed_outstanding) : '—'}</td>
      <td class="text-right money fw-700 ${pt.net_balance >= 0 ? 'text-emerald' : 'text-terracotta'}">${formatINR(pt.net_balance)}</td>
    </tr>
  `).join('') : '<tr><td colspan="4" class="empty-state">No parties yet.</td></tr>';

  container.innerHTML = `
    <div class="toolbar">
      <input type="text" class="search-input" id="party-search" placeholder="Search name, phone, or city..." value="${escapeHtml(state.partySearch)}" />
      <button class="btn btn-emerald btn-sm" id="btn-parties-new">+ Add Party</button>
    </div>

    <div class="card">
      <div class="table-wrap">
        <table class="data-table">
          <thead>
            <tr>
              <th>Name</th><th class="text-right">To Receive</th>
              <th class="text-right">To Pay</th><th class="text-right">Net Balance</th>
            </tr>
          </thead>
          <tbody>${rows}</tbody>
        </table>
      </div>
    </div>
  `;

  const searchEl = container.querySelector('#party-search');
  searchEl.addEventListener('input', (e) => {
    state.partySearch = e.target.value;
    clearTimeout(searchEl._t);
    searchEl._t = setTimeout(() => renderParties(container), 180);
  });
  container.querySelector('#btn-parties-new').addEventListener('click', () => openPartyModal());
  container.querySelectorAll('[data-open-party]').forEach((el) => {
    el.addEventListener('click', () => navigate('party-detail', { partyId: Number(el.dataset.openParty) }));
  });
}

// ---- 5. Party Detail ----
async function renderPartyDetail(container, partyId) {
  const data = await api.getParty(partyId, state.asOf);
  const { party, summary, loans } = data;
  setPageMeta(party.name);

  const loanRows = loans.length ? loans.map((l) => `
    <tr class="clickable" data-open-loan="${l.id}">
      <td class="fw-600 money">${escapeHtml(l.loan_code)}</td>
      <td>${directionBadge(l.direction)}</td>
      <td>${escapeHtml(formatRate(l.calc.current_rate, l.calc.current_rate_unit))}</td>
      <td class="text-right money">${formatINR(l.calc.outstanding_principal, false)}</td>
      <td class="text-right money text-amber">${formatINR(l.calc.outstanding_interest)}</td>
      <td class="text-right money fw-700">${formatINR(l.calc.total_outstanding)}</td>
      <td>${loanStatusBadge(l)}</td>
    </tr>
  `).join('') : '<tr><td colspan="7" class="empty-state">No loans for this party yet.</td></tr>';

  container.innerHTML = `
    <div class="detail-header">
      <div>
        <button class="back-link" id="btn-back-parties">← Back to Parties</button>
        <h2 style="margin:0;font-size:21px;">${escapeHtml(party.name)}</h2>
        <div class="text-muted" style="font-size:12.5px;margin-top:2px;">
          ${escapeHtml([party.phone, party.city].filter(Boolean).join(' · ') || 'No contact details')}
        </div>
      </div>
      <div class="filter-group">
        <button class="btn btn-emerald btn-sm" id="btn-pt-new-loan">+ New Loan</button>
        <button class="btn btn-outline btn-sm" id="btn-pt-print">Print Statement</button>
        <button class="btn btn-outline btn-sm" id="btn-pt-edit">Edit</button>
        <button class="btn btn-soft-danger btn-sm" id="btn-pt-delete">Delete</button>
      </div>
    </div>

    <div class="big-kpi-grid">
      <div class="big-kpi lent">
        <div class="big-kpi-label">To Receive</div>
        <div class="big-kpi-value text-emerald">${formatINR(summary.lent_outstanding)}</div>
      </div>
      <div class="big-kpi borrowed">
        <div class="big-kpi-label">To Pay</div>
        <div class="big-kpi-value text-terracotta">${formatINR(summary.borrowed_outstanding)}</div>
      </div>
      <div class="big-kpi net">
        <div class="big-kpi-label">Net Balance</div>
        <div class="big-kpi-value ${summary.net_balance >= 0 ? 'text-emerald' : 'text-terracotta'}">${formatINR(summary.net_balance)}</div>
      </div>
    </div>

    <div class="card mt-3">
      <div class="card-header"><h3 class="card-title">Loans (${loans.length})</h3></div>
      <div class="table-wrap">
        <table class="data-table">
          <thead>
            <tr>
              <th>Code</th><th>Type</th><th>Rate</th>
              <th class="text-right">Principal</th><th class="text-right">Interest</th>
              <th class="text-right">Total Due</th><th>Status</th>
            </tr>
          </thead>
          <tbody>${loanRows}</tbody>
        </table>
      </div>
    </div>
  `;

  container.querySelector('#btn-back-parties').addEventListener('click', () => navigate('parties'));
  container.querySelector('#btn-pt-new-loan').addEventListener('click', () => openLoanModal(null, party.id));
  container.querySelector('#btn-pt-print').addEventListener('click', () => printPartyStatement(data, state.settings));
  container.querySelector('#btn-pt-edit').addEventListener('click', () => openPartyModal(party));
  container.querySelector('#btn-pt-delete').addEventListener('click', async () => {
    if (!confirm(`Delete "${party.name}" and all their loans?`)) return;
    await api.deleteParty(party.id);
    toast('Party deleted');
    navigate('parties');
  });
  wireLoanLinks(container);
}

// ---- 6. Settings (Simple stack) ----
async function renderSettings(container) {
  setPageMeta('Settings');
  const res = await api.getSettings();
  state.settings = res.settings;
  state.dbPath = res.db_path;
  const s = res.settings;

  container.innerHTML = `
    <div class="settings-stack">
      <div class="card">
        <div class="card-header"><h3 class="card-title">Business Details (for Receipts)</h3></div>
        <div class="card-body">
          <form id="settings-form" class="form-grid">
            <div class="form-group full">
              <label>Business Name</label>
              <input type="text" name="business_name" value="${escapeHtml(s.business_name)}" required />
            </div>
            <div class="form-group">
              <label>Phone</label>
              <input type="text" name="phone" value="${escapeHtml(s.phone)}" />
            </div>
            <div class="form-group">
              <label>Default Rate Basis</label>
              <select name="default_rate_unit">
                <option value="pm" ${s.default_rate_unit === 'pm' ? 'selected' : ''}>% p.m. (Days/30)</option>
                <option value="pa" ${s.default_rate_unit === 'pa' ? 'selected' : ''}>% p.a. (Days/365)</option>
              </select>
            </div>
            <div class="form-group full">
              <label>Address</label>
              <input type="text" name="address" value="${escapeHtml(s.address)}" />
            </div>
            <div class="form-group full">
              <label>Receipt Footer Note</label>
              <input type="text" name="receipt_footer" value="${escapeHtml(s.receipt_footer)}" />
            </div>
            <div class="form-actions" style="grid-column:1 / -1;">
              <button type="submit" class="btn btn-emerald">Save</button>
            </div>
          </form>
        </div>
      </div>

      <div class="card">
        <div class="card-header"><h3 class="card-title">Backup, Restore &amp; Excel Export</h3></div>
        <div class="card-body">
          <div style="display:flex;gap:8px;flex-wrap:wrap;">
            <a class="btn btn-primary btn-sm" href="/api/backup">Download Backup (.json)</a>
            <label class="btn btn-outline btn-sm" style="cursor:pointer;">
              Restore Backup
              <input type="file" id="restore-file-input" accept="application/json,.json" hidden />
            </label>
          </div>
          <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:12px;">
            <a class="btn btn-outline btn-sm" href="/api/export/loans.csv?as_of=${encodeURIComponent(state.asOf)}">Export Loans CSV</a>
            <a class="btn btn-outline btn-sm" href="/api/export/payments.csv">Export Payments CSV</a>
            <a class="btn btn-outline btn-sm" href="/api/export/parties.csv?as_of=${encodeURIComponent(state.asOf)}">Export Parties CSV</a>
          </div>
          <div class="form-hint mt-2">Cloud storage: <code>${escapeHtml(state.dbPath || 'Firebase Firestore')}</code></div>
        </div>
      </div>
    </div>
  `;

  container.querySelector('#settings-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const body = Object.fromEntries(new FormData(e.target).entries());
    const saved = await api.saveSettings(body);
    state.settings = saved.settings;
    document.getElementById('sidebar-business-name').textContent = state.settings.business_name || 'ByajKhata';
    toast('Settings saved');
  });

  container.querySelector('#restore-file-input').addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (!confirm(`Restore from "${file.name}"? This replaces current data.`)) {
      e.target.value = '';
      return;
    }
    try {
      const parsed = JSON.parse(await file.text());
      const res = await api.restoreBackup(parsed);
      toast(`Restored ${res.restored.parties} parties, ${res.restored.loans} loans`);
      navigate('dashboard');
    } catch (err) {
      toast(`Restore failed: ${err.message}`, 'error');
    } finally {
      e.target.value = '';
    }
  });
}

// ---- Modals ----
function openPartyModal(party = null, onSaved = null) {
  const isEdit = Boolean(party);
  openModal(isEdit ? 'Edit Party' : 'Add Party', `
    <form id="party-form" class="form-grid">
      <div class="form-group full">
        <label>Name *</label>
        <input type="text" name="name" required value="${escapeHtml(party?.name || '')}" placeholder="Full name" />
      </div>
      <div class="form-group full">
        <label>Phone</label>
        <input type="tel" name="phone" value="${escapeHtml(party?.phone || '')}" placeholder="Optional" />
      </div>
      <details class="more-options">
        <summary>More details (optional)</summary>
        <div class="form-grid">
          <div class="form-group">
            <label>City</label>
            <input type="text" name="city" value="${escapeHtml(party?.city || '')}" />
          </div>
          <div class="form-group">
            <label>Email</label>
            <input type="email" name="email" value="${escapeHtml(party?.email || '')}" />
          </div>
          <div class="form-group full">
            <label>Address</label>
            <input type="text" name="address" value="${escapeHtml(party?.address || '')}" />
          </div>
          <div class="form-group full">
            <label>Notes</label>
            <input type="text" name="notes" value="${escapeHtml(party?.notes || '')}" />
          </div>
        </div>
      </details>
      <div class="form-actions" style="grid-column:1 / -1;">
        <button type="button" class="btn btn-outline" id="m-cancel">Cancel</button>
        <button type="submit" class="btn btn-emerald">${isEdit ? 'Save' : 'Add Party'}</button>
      </div>
    </form>
  `, {
    onMount: (body) => {
      body.querySelector('#m-cancel').addEventListener('click', closeModal);
      body.querySelector('#party-form').addEventListener('submit', async (e) => {
        e.preventDefault();
        const data = Object.fromEntries(new FormData(e.target).entries());
        data.party_type = 'both';
        try {
          const saved = isEdit ? await api.updateParty(party.id, data) : await api.createParty(data);
          toast(isEdit ? 'Party updated' : 'Party added');
          closeModal();
          if (onSaved) onSaved(saved);
          else navigate(state.view);
        } catch (err) {
          toast(err.message, 'error');
        }
      });
    }
  });
}

async function openLoanModal(loan = null, presetPartyId = null, presetDirection = 'lent') {
  await ensurePartiesCache();

  const isEdit = Boolean(loan);
  const s = state.settings;
  let direction = loan?.direction || presetDirection || 'lent';
  const defRateUnit = loan?.rate_unit || s.default_rate_unit || 'pm';
  const defIntType = loan?.interest_type || s.default_interest_type || 'simple';
  const defComp = loan?.compounding || s.default_compounding || 'monthly';

  const initialPartyId = loan?.party_id || presetPartyId || '';
  const initialParty = state.partiesCache.find((pt) => pt.id === Number(initialPartyId)) || null;
  const initialPartyText = initialParty
    ? `${initialParty.name}${initialParty.phone ? ` (${initialParty.phone})` : ''}`
    : '';

  const initialLenderId = loan?.lender_id || '';
  const initialLender = state.partiesCache.find((pt) => pt.id === Number(initialLenderId)) || null;
  const initialLenderText = initialLender
    ? `${initialLender.name}${initialLender.phone ? ` (${initialLender.phone})` : ''}`
    : '';

  openModal(isEdit ? `Edit ${loan.loan_code}` : 'New Loan', `
    <form id="loan-form" class="form-grid" autocomplete="off">
      <div class="form-group full">
        <div class="seg-toggle">
          <div class="seg-option ${direction === 'lent' ? 'active-lent' : ''}" data-pick-dir="lent">↗ Lent (I Gave)</div>
          <div class="seg-option ${direction === 'borrowed' ? 'active-borrowed' : ''}" data-pick-dir="borrowed">↙ Borrowed (I Took)</div>
        </div>
        <input type="hidden" name="direction" value="${direction}" />
      </div>

      <div class="form-group">
        <label>Party *</label>
        <div class="combo-wrap" id="party-combo">
          <div class="combo-input-wrap">
            <input type="text" id="party-search-input" placeholder="Search borrower / party..." value="${escapeHtml(initialPartyText)}" autocomplete="off" />
            <button type="button" class="combo-clear" id="party-combo-clear" title="Clear" ${initialParty ? '' : 'hidden'}>✕</button>
          </div>
          <input type="hidden" name="party_id" id="party-id-hidden" value="${initialParty ? initialParty.id : ''}" />
          <div class="combo-dropdown" id="party-combo-dropdown" hidden></div>
        </div>
      </div>

      <div class="form-group">
        <label>Lender (Who is lending)</label>
        <div class="combo-wrap" id="lender-combo">
          <div class="combo-input-wrap">
            <input type="text" id="lender-search-input" placeholder="Search lender (blank = Self)..." value="${escapeHtml(initialLenderText)}" autocomplete="off" />
            <button type="button" class="combo-clear" id="lender-combo-clear" title="Clear" ${initialLender ? '' : 'hidden'}>✕</button>
          </div>
          <input type="hidden" name="lender_id" id="lender-id-hidden" value="${initialLender ? initialLender.id : ''}" />
          <div class="combo-dropdown" id="lender-combo-dropdown" hidden></div>
        </div>
      </div>

      <div class="form-group">
        <label>Amount (₹) *</label>
        <input type="number" name="principal" step="0.01" min="1" required value="${loan?.principal || ''}" placeholder="100000" />
      </div>

      <div class="form-group">
        <label>Interest Rate *</label>
        <div class="input-inline">
          <input type="number" name="rate" step="0.01" min="0" required value="${loan?.rate ?? (defRateUnit === 'pm' ? 2 : 12)}" />
          <select name="rate_unit" style="width:105px;">
            <option value="pm" ${defRateUnit === 'pm' ? 'selected' : ''}>% p.m.</option>
            <option value="pa" ${defRateUnit === 'pa' ? 'selected' : ''}>% p.a.</option>
          </select>
        </div>
        <span class="form-hint">Days/30 (p.m.) · Days/365 (p.a.)</span>
      </div>

      <div class="form-group">
        <label>Type</label>
        <select name="interest_type" id="lf-int-type">
          <option value="simple" ${defIntType === 'simple' ? 'selected' : ''}>Simple</option>
          <option value="compound" ${defIntType === 'compound' ? 'selected' : ''}>Compound</option>
        </select>
      </div>

      <div class="form-group">
        <label>Start Date *</label>
        <input type="date" name="start_date" required value="${loan?.start_date || todayISO()}" />
      </div>

      <div class="form-group full" id="lf-comp-wrap" ${defIntType !== 'compound' ? 'hidden' : ''}>
        <label>Compounding</label>
        <select name="compounding" id="lf-comp">
          <option value="monthly" ${defComp === 'monthly' ? 'selected' : ''}>Monthly</option>
          <option value="quarterly" ${defComp === 'quarterly' ? 'selected' : ''}>Quarterly</option>
          <option value="half_yearly" ${defComp === 'half_yearly' ? 'selected' : ''}>Half-Yearly</option>
          <option value="yearly" ${defComp === 'yearly' ? 'selected' : ''}>Yearly</option>
        </select>
      </div>

      <details class="more-options" ${loan?.due_date || loan?.notes ? 'open' : ''}>
        <summary>More options (Due date, Notes)</summary>
        <div class="form-grid">
          <div class="form-group">
            <label>Due Date</label>
            <input type="date" name="due_date" value="${loan?.due_date || ''}" />
          </div>
          <div class="form-group">
            <label>Notes</label>
            <input type="text" name="notes" value="${escapeHtml(loan?.notes || '')}" placeholder="Optional" />
          </div>
        </div>
      </details>

      <div class="form-actions" style="grid-column:1 / -1;">
        <button type="button" class="btn btn-outline" id="m-cancel">Cancel</button>
        <button type="submit" class="btn btn-emerald">${isEdit ? 'Save' : 'Create Loan'}</button>
      </div>
    </form>
  `, {
    onMount: (body) => {
      const dirInput = body.querySelector('input[name="direction"]');

      function attachPartyPicker({ wrap, input, clearBtn, hidden, dropdown, allowFullAdd }) {
        let highlightedIdx = -1;
        let currentMatches = [];

        const selectParty = (pt) => {
          hidden.value = String(pt.id);
          input.value = `${pt.name}${pt.phone ? ` (${pt.phone})` : ''}`;
          clearBtn.hidden = false;
          dropdown.hidden = true;
          highlightedIdx = -1;
        };

        const renderDropdown = () => {
          const q = input.value.trim().toLowerCase();
          currentMatches = state.partiesCache
            .filter((pt) => !q || `${pt.name} ${pt.phone || ''} ${pt.city || ''}`.toLowerCase().includes(q))
            .sort((a, b) => a.name.localeCompare(b.name));

          const exactExists = q && state.partiesCache.some((pt) => pt.name.trim().toLowerCase() === q);

          const optionsHtml = currentMatches.length
            ? currentMatches.map((pt, idx) => {
              const meta = [pt.phone, pt.city].filter(Boolean).join(' · ');
              return `
                <div class="combo-option ${idx === highlightedIdx ? 'highlighted' : ''}" data-pick-idx="${idx}">
                  <div class="combo-option-main">
                    <div class="combo-option-name">${escapeHtml(pt.name)}</div>
                    ${meta ? `<div class="combo-option-meta">${escapeHtml(meta)}</div>` : ''}
                  </div>
                </div>
              `;
            }).join('')
            : '<div class="combo-empty">No matching party found.</div>';

          const addNewHtml = q && !exactExists
            ? `<div class="combo-add-new" data-quick-add="1">+ Add "<strong>${escapeHtml(input.value.trim())}</strong>" as new party</div>`
            : (allowFullAdd ? '<div class="combo-add-new" data-full-add="1">+ Add new party</div>' : '');

          dropdown.innerHTML = optionsHtml + addNewHtml;
          dropdown.hidden = false;

          dropdown.querySelectorAll('[data-pick-idx]').forEach((el) => {
            el.addEventListener('mousedown', (e) => {
              e.preventDefault();
              const pt = currentMatches[Number(el.dataset.pickIdx)];
              if (pt) selectParty(pt);
            });
          });

          dropdown.querySelector('[data-quick-add]')?.addEventListener('mousedown', async (e) => {
            e.preventDefault();
            const newName = input.value.trim();
            if (!newName) return;
            try {
              const created = await api.createParty({ name: newName, party_type: 'both' });
              state.partiesCache.push(created);
              selectParty(created);
              toast(`Added "${created.name}"`);
            } catch (err) {
              toast(err.message, 'error');
            }
          });

          dropdown.querySelector('[data-full-add]')?.addEventListener('mousedown', (e) => {
            e.preventDefault();
            openPartyModal(null, (created) => {
              state.partiesCache.push(created);
              openLoanModal(loan, created.id);
            });
          });
        };

        input.addEventListener('focus', () => { highlightedIdx = -1; renderDropdown(); });
        input.addEventListener('input', () => {
          hidden.value = '';
          clearBtn.hidden = !input.value;
          highlightedIdx = 0;
          renderDropdown();
        });
        input.addEventListener('keydown', (e) => {
          if (dropdown.hidden && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) return renderDropdown();
          if (e.key === 'ArrowDown' && currentMatches.length) {
            e.preventDefault();
            highlightedIdx = (highlightedIdx + 1) % currentMatches.length;
            renderDropdown();
          } else if (e.key === 'ArrowUp' && currentMatches.length) {
            e.preventDefault();
            highlightedIdx = (highlightedIdx - 1 + currentMatches.length) % currentMatches.length;
            renderDropdown();
          } else if (e.key === 'Enter' && !dropdown.hidden && highlightedIdx >= 0 && currentMatches[highlightedIdx]) {
            e.preventDefault();
            selectParty(currentMatches[highlightedIdx]);
          } else if (e.key === 'Escape' && !dropdown.hidden) {
            e.stopPropagation();
            dropdown.hidden = true;
          }
        });
        clearBtn.addEventListener('click', () => {
          hidden.value = '';
          input.value = '';
          clearBtn.hidden = true;
          input.focus();
          renderDropdown();
        });
        body.addEventListener('mousedown', (e) => {
          if (!wrap.contains(e.target)) dropdown.hidden = true;
        });

        return { renderDropdown, input, hidden };
      }

      const partyPicker = attachPartyPicker({
        wrap: body.querySelector('#party-combo'),
        input: body.querySelector('#party-search-input'),
        clearBtn: body.querySelector('#party-combo-clear'),
        hidden: body.querySelector('#party-id-hidden'),
        dropdown: body.querySelector('#party-combo-dropdown'),
        allowFullAdd: true
      });

      const lenderPicker = attachPartyPicker({
        wrap: body.querySelector('#lender-combo'),
        input: body.querySelector('#lender-search-input'),
        clearBtn: body.querySelector('#lender-combo-clear'),
        hidden: body.querySelector('#lender-id-hidden'),
        dropdown: body.querySelector('#lender-combo-dropdown'),
        allowFullAdd: false
      });

      body.querySelectorAll('[data-pick-dir]').forEach((opt) => {
        opt.addEventListener('click', () => {
          direction = opt.dataset.pickDir;
          dirInput.value = direction;
          body.querySelectorAll('[data-pick-dir]').forEach((o) => o.classList.remove('active-lent', 'active-borrowed'));
          opt.classList.add(direction === 'lent' ? 'active-lent' : 'active-borrowed');
        });
      });

      const typeSel = body.querySelector('#lf-int-type');
      const compWrap = body.querySelector('#lf-comp-wrap');
      typeSel.addEventListener('change', () => {
        compWrap.hidden = typeSel.value !== 'compound';
      });

      body.querySelector('#m-cancel').addEventListener('click', closeModal);
      body.querySelector('#loan-form').addEventListener('submit', async (e) => {
        e.preventDefault();
        if (!partyPicker.hidden.value) {
          const typed = partyPicker.input.value.trim().toLowerCase();
          const match = state.partiesCache.find((pt) => pt.name.trim().toLowerCase() === typed);
          if (match) {
            partyPicker.hidden.value = String(match.id);
          } else {
            toast('Select a party from the list (or click + Add new party).', 'error');
            partyPicker.input.focus();
            partyPicker.renderDropdown();
            return;
          }
        }
        let lenderId = null;
        if (lenderPicker.hidden.value) {
          lenderId = Number(lenderPicker.hidden.value);
        } else if (lenderPicker.input.value.trim()) {
          const typed = lenderPicker.input.value.trim().toLowerCase();
          const match = state.partiesCache.find((pt) => pt.name.trim().toLowerCase() === typed);
          if (match) {
            lenderId = match.id;
          } else {
            toast('Select a lender from the list (or click + Add as new party), or leave blank for Self.', 'error');
            lenderPicker.input.focus();
            lenderPicker.renderDropdown();
            return;
          }
        }
        const payload = Object.fromEntries(new FormData(e.target).entries());
        payload.party_id = Number(partyPicker.hidden.value);
        payload.lender_id = lenderId;
        payload.principal = Number(payload.principal);
        payload.rate = Number(payload.rate);
        payload.day_count = 'actual';
        if (!payload.compounding) payload.compounding = defComp;
        try {
          const saved = isEdit ? await api.updateLoan(loan.id, payload) : await api.createLoan(payload);
          toast(isEdit ? 'Loan saved' : `Created ${saved.loan_code}`);
          closeModal();
          navigate('loan-detail', { loanId: saved.id });
        } catch (err) {
          toast(err.message, 'error');
        }
      });
    }
  });
}

async function openPaymentModal(loanOrId) {
  const loan = typeof loanOrId === 'object' ? loanOrId : await api.getLoan(loanOrId, state.asOf);
  const payDate = state.asOf;
  const quote = await api.quoteLoan(loan.id, payDate);

  openModal(`Record Payment — ${loan.party_name}`, `
    <div class="preview-box mb-2">
      <div><div class="info-item-label">Total Due</div><div class="money fw-700" id="pq-total">${formatINR(quote.total_outstanding)}</div></div>
      <div><div class="info-item-label">Principal</div><div class="money fw-600" id="pq-pri">${formatINR(quote.outstanding_principal)}</div></div>
      <div><div class="info-item-label">Interest</div><div class="money fw-600 text-amber" id="pq-int">${formatINR(quote.outstanding_interest)}</div></div>
    </div>

    <form id="pay-form" class="form-grid">
      <div class="form-group">
        <label>Date *</label>
        <input type="date" name="date" id="pf-date" required value="${escapeHtml(payDate)}" />
      </div>
      <div class="form-group">
        <label>Amount (₹) *</label>
        <div class="input-inline">
          <input type="number" name="total_amount" id="pf-total" step="0.01" min="0.01" required value="${quote.total_outstanding > 0 ? quote.total_outstanding : ''}" />
          <button type="button" class="btn btn-outline btn-xs" id="btn-pf-auto">Auto</button>
        </div>
      </div>
      <div class="form-group">
        <label>Interest (₹)</label>
        <input type="number" name="interest_paid" id="pf-int" step="0.01" min="0" value="${quote.outstanding_interest}" />
      </div>
      <div class="form-group">
        <label>Principal (₹)</label>
        <input type="number" name="principal_paid" id="pf-pri" step="0.01" min="0" value="${quote.outstanding_principal}" />
      </div>
      <div class="form-group">
        <label>Mode</label>
        <select name="payment_mode">
          <option value="Cash">Cash</option>
          <option value="UPI">UPI</option>
          <option value="Bank Transfer">Bank Transfer</option>
          <option value="Cheque">Cheque</option>
        </select>
      </div>
      <div class="form-group">
        <label>Reference / Note</label>
        <input type="text" name="notes" placeholder="Optional" />
      </div>
      <div class="form-group full">
        <label class="checkbox-row">
          <input type="checkbox" name="close_loan" id="pf-close" />
          <span>Mark loan as closed</span>
        </label>
      </div>
      <div class="form-actions" style="grid-column:1 / -1;">
        <button type="button" class="btn btn-outline" id="m-cancel">Cancel</button>
        <button type="submit" class="btn btn-emerald">Save Payment</button>
      </div>
    </form>
  `, {
    onMount: (body) => {
      let curQuote = quote;
      const dateEl = body.querySelector('#pf-date');
      const totalEl = body.querySelector('#pf-total');
      const intEl = body.querySelector('#pf-int');
      const priEl = body.querySelector('#pf-pri');
      const closeEl = body.querySelector('#pf-close');

      const autoAllocate = () => {
        const amt = Math.max(0, Number(totalEl.value || 0));
        const intPart = Math.min(amt, curQuote.outstanding_interest);
        intEl.value = intPart.toFixed(2);
        priEl.value = Math.max(0, amt - intPart).toFixed(2);
        closeEl.checked = curQuote.total_outstanding > 0 && Math.abs(amt - curQuote.total_outstanding) < 0.5;
      };

      const syncTotal = () => {
        totalEl.value = (Math.max(0, Number(intEl.value || 0)) + Math.max(0, Number(priEl.value || 0))).toFixed(2);
      };

      dateEl.addEventListener('change', async () => {
        if (!dateEl.value) return;
        curQuote = await api.quoteLoan(loan.id, dateEl.value);
        body.querySelector('#pq-total').textContent = formatINR(curQuote.total_outstanding);
        body.querySelector('#pq-pri').textContent = formatINR(curQuote.outstanding_principal);
        body.querySelector('#pq-int').textContent = formatINR(curQuote.outstanding_interest);
        autoAllocate();
      });

      totalEl.addEventListener('input', autoAllocate);
      body.querySelector('#btn-pf-auto').addEventListener('click', autoAllocate);
      intEl.addEventListener('input', syncTotal);
      priEl.addEventListener('input', syncTotal);
      body.querySelector('#m-cancel').addEventListener('click', closeModal);

      body.querySelector('#pay-form').addEventListener('submit', async (e) => {
        e.preventDefault();
        const fd = new FormData(e.target);
        try {
          const res = await api.addPayment(loan.id, {
            date: fd.get('date'),
            total_amount: Number(fd.get('total_amount')),
            interest_paid: Number(fd.get('interest_paid')),
            principal_paid: Number(fd.get('principal_paid')),
            payment_mode: fd.get('payment_mode'),
            notes: fd.get('notes'),
            close_loan: closeEl.checked
          });
          toast(`Saved (${res.payment.receipt_no})`);
          closeModal();
          if (state.view === 'loan-detail' && state.selectedLoanId === loan.id) {
            await renderLoanDetail(document.getElementById('view-container'), loan.id);
          } else {
            navigate(state.view);
          }
          if (confirm(`Print receipt ${res.payment.receipt_no}?`)) {
            printPaymentReceipt(res.payment, res.loan, state.settings);
          }
        } catch (err) {
          toast(err.message, 'error');
        }
      });
    }
  });
}

function openRateChangeModal(loan) {
  openModal(`Change Rate — ${loan.loan_code}`, `
    <form id="rate-form" class="form-grid">
      <div class="form-group">
        <label>Effective Date *</label>
        <input type="date" name="effective_date" required value="${escapeHtml(state.asOf)}" />
      </div>
      <div class="form-group">
        <label>New Rate *</label>
        <div class="input-inline">
          <input type="number" name="rate" step="0.01" min="0" required value="${loan.calc.current_rate}" />
          <select name="rate_unit" style="width:105px;">
            <option value="pm" ${loan.calc.current_rate_unit === 'pm' ? 'selected' : ''}>% p.m.</option>
            <option value="pa" ${loan.calc.current_rate_unit === 'pa' ? 'selected' : ''}>% p.a.</option>
          </select>
        </div>
      </div>
      <div class="form-group full">
        <label>Note (optional)</label>
        <input type="text" name="notes" placeholder="Reason for change" />
      </div>
      <div class="form-actions" style="grid-column:1 / -1;">
        <button type="button" class="btn btn-outline" id="m-cancel">Cancel</button>
        <button type="submit" class="btn btn-emerald">Apply Rate</button>
      </div>
    </form>
  `, {
    onMount: (body) => {
      body.querySelector('#m-cancel').addEventListener('click', closeModal);
      body.querySelector('#rate-form').addEventListener('submit', async (e) => {
        e.preventDefault();
        const data = Object.fromEntries(new FormData(e.target).entries());
        data.rate = Number(data.rate);
        try {
          await api.addRateChange(loan.id, data);
          toast('Rate updated');
          closeModal();
          renderLoanDetail(document.getElementById('view-container'), loan.id);
        } catch (err) {
          toast(err.message, 'error');
        }
      });
    }
  });
}

async function copyReminder(loan) {
  const msg = buildReminderMessage(loan, state.settings);
  try {
    await navigator.clipboard.writeText(msg);
    toast('Reminder copied');
  } catch {
    openModal('Copy Reminder', `<textarea rows="4" readonly>${escapeHtml(msg)}</textarea>`);
  }
}

function wireLoanLinks(container) {
  container.querySelectorAll('[data-open-loan]').forEach((el) => {
    el.addEventListener('click', (e) => {
      if (e.target.closest('[data-pay-loan]') || e.target.closest('[data-copy-loan]')) return;
      e.preventDefault();
      navigate('loan-detail', { loanId: Number(el.dataset.openLoan) });
    });
  });
  container.querySelectorAll('[data-pay-loan]').forEach((el) => {
    el.addEventListener('click', (e) => {
      e.stopPropagation();
      openPaymentModal(Number(el.dataset.payLoan));
    });
  });
}

async function openQuickPaymentModal() {
  const res = await api.getLoans(state.asOf);
  const activeLoans = (res.loans || []).filter((l) => l.status === 'active');

  if (!activeLoans.length) {
    toast('No active loans yet. Add a Lent or Borrow entry first.', 'error');
    return;
  }

  openModal('Payment Receipt — Select Loan', `
    <div class="form-group">
      <label>Search Borrower / Lender / Loan Code</label>
      <input type="text" id="qp-search" placeholder="Type name, lender, or code..." autocomplete="off" />
    </div>
    <div id="qp-list" class="mt-2" style="max-height:320px;overflow-y:auto;border:1px solid var(--border);border-radius:var(--radius-sm);"></div>
  `, {
    onMount: (body) => {
      const searchEl = body.querySelector('#qp-search');
      const listEl = body.querySelector('#qp-list');

      const renderList = () => {
        const q = searchEl.value.trim().toLowerCase();
        const matches = activeLoans.filter((l) =>
          !q || `${l.party_name} ${l.lender_name || ''} ${l.loan_code} ${l.party_phone || ''}`.toLowerCase().includes(q)
        );
        listEl.innerHTML = matches.length ? matches.map((l) => `
          <div class="simple-row" style="cursor:pointer;" data-pick-loan="${l.id}">
            <div>
              <div class="fw-600">${escapeHtml(l.party_name)} <span class="text-faint" style="font-weight:400;">(${escapeHtml(l.loan_code)})</span></div>
              <div style="font-size:12px;color:#5a6a65;margin-top:2px;">
                ${directionBadge(l.direction)} · Lender: ${escapeHtml(l.lender_name || 'Self')} · ${escapeHtml(formatRate(l.calc.current_rate, l.calc.current_rate_unit))}
              </div>
            </div>
            <div class="text-right">
              <div class="money fw-700">${formatINR(l.calc.total_outstanding)}</div>
              <div style="font-size:11px;color:#5a6a65;">Pri ${formatINR(l.calc.outstanding_principal, false)} · Int ${formatINR(l.calc.outstanding_interest, false)}</div>
            </div>
          </div>
        `).join('') : '<div class="empty-state" style="padding:22px;">No matching active loans.</div>';

        listEl.querySelectorAll('[data-pick-loan]').forEach((row) => {
          row.addEventListener('click', () => {
            const loan = activeLoans.find((x) => x.id === Number(row.dataset.pickLoan));
            if (loan) openPaymentModal(loan);
          });
        });
      };

      searchEl.addEventListener('input', renderList);
      renderList();
      setTimeout(() => searchEl.focus(), 50);
    }
  });
}

// ---- Boot ----
async function init() {
  const asOfEl = document.getElementById('global-as-of');
  asOfEl.value = state.asOf;
  asOfEl.addEventListener('change', () => {
    if (asOfEl.value) {
      state.asOf = asOfEl.value;
      navigate(state.view);
    }
  });

  document.querySelectorAll('.nav-item').forEach((btn) => {
    btn.addEventListener('click', () => navigate(btn.dataset.view));
  });
  document.getElementById('menu-toggle').addEventListener('click', () => {
    document.getElementById('sidebar').classList.toggle('open');
  });
  document.getElementById('topbar-lent').addEventListener('click', () => openLoanModal(null, null, 'lent'));
  document.getElementById('topbar-borrow').addEventListener('click', () => openLoanModal(null, null, 'borrowed'));
  document.getElementById('topbar-payment').addEventListener('click', () => openQuickPaymentModal());
  document.getElementById('topbar-new-party').addEventListener('click', () => openPartyModal());

  document.getElementById('modal-close').addEventListener('click', closeModal);
  document.getElementById('modal-backdrop').addEventListener('click', (e) => {
    if (e.target.id === 'modal-backdrop') closeModal();
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') closeModal();
  });

  try {
    const sRes = await api.getSettings();
    state.settings = sRes.settings || {};
    state.dbPath = sRes.db_path || '';
    document.getElementById('sidebar-business-name').textContent = state.settings.business_name || 'ByajKhata';
  } catch (err) {
    console.warn('Settings load failed:', err);
  }

  await navigate('dashboard');
}

init();
