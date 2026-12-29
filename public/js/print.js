import { escapeHtml, formatDate, formatINR, formatLoanFormula, formatRate, printHTML } from './utils.js';

function businessHeader(settings, docTitle, refLine) {
  return `
    <div class="print-header">
      <div>
        <div class="print-brand">${escapeHtml(settings.business_name || 'ByajKhata Finance')}</div>
        ${settings.owner_name ? `<div>${escapeHtml(settings.owner_name)}</div>` : ''}
        ${settings.address ? `<div style="color:#444;">${escapeHtml(settings.address)}</div>` : ''}
        ${settings.phone ? `<div style="color:#444;">Ph: ${escapeHtml(settings.phone)}</div>` : ''}
      </div>
      <div>
        <div class="print-doc-title">${escapeHtml(docTitle)}</div>
        <div style="text-align:right;color:#444;margin-top:4px;">${refLine}</div>
      </div>
    </div>
  `;
}

export function printPaymentReceipt(payment, loan, settings) {
  const isLent = loan.direction === 'lent';
  const html = `
    <div class="print-sheet">
      <div class="print-receipt-box">
        ${businessHeader(settings, 'Payment Receipt', `Receipt #: <strong>${escapeHtml(payment.receipt_no)}</strong><br/>Date: ${escapeHtml(formatDate(payment.date))}`)}

        <div class="print-meta-grid">
          <div><strong>${isLent ? 'Received From' : 'Paid To'}:</strong><br/>${escapeHtml(loan.party_name)}${loan.party_phone ? ` (${escapeHtml(loan.party_phone)})` : ''}</div>
          <div><strong>Loan Reference:</strong><br/>${escapeHtml(loan.loan_code)} (${isLent ? 'Money Lent' : 'Money Borrowed'})${loan.lender_name ? `<br/>Lender: ${escapeHtml(loan.lender_name)}` : ''}</div>
          <div><strong>Payment Mode:</strong><br/>${escapeHtml(payment.payment_mode || 'Cash')}${payment.reference_no ? ` · Ref: ${escapeHtml(payment.reference_no)}` : ''}</div>
          <div><strong>Notes:</strong><br/>${escapeHtml(payment.notes || '—')}</div>
        </div>

        <table class="print-table">
          <thead>
            <tr>
              <th>Component</th>
              <th class="text-right">Amount (₹)</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td>Interest ${isLent ? 'Received' : 'Paid'}</td>
              <td class="text-right">${escapeHtml(formatINR(payment.interest_paid))}</td>
            </tr>
            <tr>
              <td>Principal ${isLent ? 'Recovered' : 'Repaid'}</td>
              <td class="text-right">${escapeHtml(formatINR(payment.principal_paid))}</td>
            </tr>
            <tr style="font-weight:700;background:#eff2ee;">
              <td>Total Payment Amount</td>
              <td class="text-right">${escapeHtml(formatINR(payment.total_amount))}</td>
            </tr>
          </tbody>
        </table>

        <div style="margin-top:14px;font-size:11.5px;color:#444;">
          <strong>Balance Snapshot (as of ${escapeHtml(formatDate(loan.calc.as_of_date))}):</strong>
          Outstanding Principal: ${escapeHtml(formatINR(loan.calc.outstanding_principal))} ·
          Unpaid Interest: ${escapeHtml(formatINR(loan.calc.outstanding_interest))} ·
          Total Due: <strong>${escapeHtml(formatINR(loan.calc.total_outstanding))}</strong>
        </div>

        <div class="print-sign-row">
          <div class="print-sign-line">${isLent ? 'Payer Signature' : 'Receiver Signature'}</div>
          <div class="print-sign-line">Authorised Signatory</div>
        </div>
        <div class="print-footer">${escapeHtml(settings.receipt_footer || '')}</div>
      </div>
    </div>
  `;
  printHTML(html);
}

export function printLoanStatement(loan, settings) {
  const isLent = loan.direction === 'lent';
  const rows = (loan.calc.breakdown || []).map((b) => `
    <tr>
      <td>${escapeHtml(b.from_date ? `${formatDate(b.from_date)} – ${formatDate(b.to_date)}` : formatDate(b.date))}</td>
      <td>${escapeHtml(b.description)}${b.compounded_amount ? ` (+${escapeHtml(formatINR(b.compounded_amount))})` : ''}</td>
      <td class="text-right">${b.days || '—'}</td>
      <td class="text-right">${escapeHtml(formatINR(b.base))}</td>
      <td class="text-right">${escapeHtml(formatRate(b.rate, b.rate_unit))}</td>
      <td class="text-right">${b.interest_delta ? escapeHtml(formatINR(b.interest_delta)) : '—'}</td>
      <td class="text-right">${b.principal_delta ? escapeHtml(formatINR(b.principal_delta)) : '—'}</td>
      <td class="text-right"><strong>${escapeHtml(formatINR(b.balance_after))}</strong></td>
    </tr>
  `).join('');

  const html = `
    <div class="print-sheet">
      ${businessHeader(settings, 'Loan Statement', `Loan: <strong>${escapeHtml(loan.loan_code)}</strong><br/>As of: ${escapeHtml(formatDate(loan.calc.as_of_date))}`)}

      <div class="print-meta-grid">
        <div><strong>Party:</strong> ${escapeHtml(loan.party_name)} ${loan.party_phone ? `(${escapeHtml(loan.party_phone)})` : ''}${loan.lender_name ? ` · <strong>Lender:</strong> ${escapeHtml(loan.lender_name)}` : ''}</div>
        <div><strong>Type:</strong> ${isLent ? 'Money Lent (Receivable)' : 'Money Borrowed (Payable)'}</div>
        <div><strong>Start Date:</strong> ${escapeHtml(formatDate(loan.start_date))} · <strong>Due Date:</strong> ${escapeHtml(formatDate(loan.due_date))}</div>
        <div><strong>Formula:</strong> ${escapeHtml(formatLoanFormula(loan))} · Current Rate: ${escapeHtml(formatRate(loan.calc.current_rate, loan.calc.current_rate_unit))}</div>
        ${loan.collateral ? `<div><strong>Collateral / Security:</strong> ${escapeHtml(loan.collateral)}</div>` : ''}
        ${loan.notes ? `<div><strong>Notes:</strong> ${escapeHtml(loan.notes)}</div>` : ''}
      </div>

      <div class="print-summary-box">
        <div><div style="font-size:10px;color:#555;">TOTAL DISBURSED</div><div style="font-weight:700;">${escapeHtml(formatINR(loan.calc.total_disbursed))}</div></div>
        <div><div style="font-size:10px;color:#555;">TOTAL INTEREST ACCRUED</div><div style="font-weight:700;">${escapeHtml(formatINR(loan.calc.total_interest_accrued))}</div></div>
        <div><div style="font-size:10px;color:#555;">TOTAL PAID</div><div style="font-weight:700;">${escapeHtml(formatINR(loan.calc.total_paid))}</div></div>
        <div><div style="font-size:10px;color:#555;">NET OUTSTANDING</div><div style="font-weight:700;">${escapeHtml(formatINR(loan.calc.total_outstanding))}</div></div>
      </div>

      <h3 style="margin:12px 0 6px;font-size:13px;">Calculation &amp; Transaction Breakdown</h3>
      <table class="print-table">
        <thead>
          <tr>
            <th>Date / Period</th>
            <th>Details</th>
            <th class="text-right">Days</th>
            <th class="text-right">Base</th>
            <th class="text-right">Rate</th>
            <th class="text-right">Interest Δ</th>
            <th class="text-right">Principal Δ</th>
            <th class="text-right">Balance</th>
          </tr>
        </thead>
        <tbody>${rows || '<tr><td colspan="8">No entries</td></tr>'}</tbody>
      </table>

      <div class="print-sign-row">
        <div class="print-sign-line">Party Confirmation</div>
        <div class="print-sign-line">Authorised Signatory</div>
      </div>
      <div class="print-footer">${escapeHtml(settings.receipt_footer || '')}</div>
    </div>
  `;
  printHTML(html);
}

export function printPartyStatement(data, settings) {
  const { party, summary, loans, timeline, as_of_date } = data;
  const loanRows = loans.map((l) => `
    <tr>
      <td>${escapeHtml(l.loan_code)}</td>
      <td>${l.direction === 'lent' ? 'Lent' : 'Borrowed'}</td>
      <td>${escapeHtml(formatDate(l.start_date))}</td>
      <td>${escapeHtml(formatRate(l.calc.current_rate, l.calc.current_rate_unit))} (${escapeHtml(l.interest_type)})</td>
      <td class="text-right">${escapeHtml(formatINR(l.calc.total_disbursed))}</td>
      <td class="text-right">${escapeHtml(formatINR(l.calc.outstanding_principal))}</td>
      <td class="text-right">${escapeHtml(formatINR(l.calc.outstanding_interest))}</td>
      <td class="text-right"><strong>${escapeHtml(formatINR(l.calc.total_outstanding))}</strong></td>
      <td>${escapeHtml(l.status)}</td>
    </tr>
  `).join('');

  const tlRows = timeline.map((t) => `
    <tr>
      <td>${escapeHtml(formatDate(t.date))}</td>
      <td>${escapeHtml(t.ref)}</td>
      <td>${escapeHtml(t.description)}</td>
      <td class="text-right">${escapeHtml(formatINR(t.amount))}</td>
    </tr>
  `).join('');

  const html = `
    <div class="print-sheet">
      ${businessHeader(settings, 'Party Ledger Statement', `Party: <strong>${escapeHtml(party.name)}</strong><br/>As of: ${escapeHtml(formatDate(as_of_date))}`)}

      <div class="print-meta-grid">
        <div><strong>Contact:</strong> ${escapeHtml(party.phone || '—')} ${party.email ? `· ${escapeHtml(party.email)}` : ''}</div>
        <div><strong>Address:</strong> ${escapeHtml([party.address, party.city].filter(Boolean).join(', ') || '—')}</div>
      </div>

      <div class="print-summary-box">
        <div><div style="font-size:10px;color:#555;">TO RECEIVE (LENT)</div><div style="font-weight:700;">${escapeHtml(formatINR(summary.lent_outstanding))}</div></div>
        <div><div style="font-size:10px;color:#555;">TO PAY (BORROWED)</div><div style="font-weight:700;">${escapeHtml(formatINR(summary.borrowed_outstanding))}</div></div>
        <div><div style="font-size:10px;color:#555;">NET BALANCE</div><div style="font-weight:700;">${escapeHtml(formatINR(summary.net_balance))}</div></div>
        <div><div style="font-size:10px;color:#555;">POSITION</div><div style="font-weight:700;">${summary.net_balance >= 0 ? 'Net Receivable' : 'Net Payable'}</div></div>
      </div>

      <h3 style="margin:12px 0 6px;font-size:13px;">Loans Summary</h3>
      <table class="print-table">
        <thead>
          <tr>
            <th>Code</th><th>Type</th><th>Start</th><th>Rate</th>
            <th class="text-right">Disbursed</th><th class="text-right">Pri. Due</th>
            <th class="text-right">Int. Due</th><th class="text-right">Total Due</th><th>Status</th>
          </tr>
        </thead>
        <tbody>${loanRows || '<tr><td colspan="9">No loans</td></tr>'}</tbody>
      </table>

      <h3 style="margin:16px 0 6px;font-size:13px;">Transaction History</h3>
      <table class="print-table">
        <thead><tr><th>Date</th><th>Ref</th><th>Description</th><th class="text-right">Amount</th></tr></thead>
        <tbody>${tlRows || '<tr><td colspan="4">No transactions</td></tr>'}</tbody>
      </table>

      <div class="print-footer">${escapeHtml(settings.receipt_footer || '')}</div>
    </div>
  `;
  printHTML(html);
}

export function printBusinessReport(report, settings) {
  const rows = report.by_party.map((pt) => `
    <tr>
      <td>${escapeHtml(pt.party_name)}</td>
      <td class="text-right">${escapeHtml(formatINR(pt.lent_outstanding))}</td>
      <td class="text-right">${escapeHtml(formatINR(pt.borrowed_outstanding))}</td>
      <td class="text-right">${escapeHtml(formatINR(pt.interest_earned))}</td>
      <td class="text-right">${escapeHtml(formatINR(pt.interest_paid))}</td>
      <td class="text-right"><strong>${escapeHtml(formatINR(pt.net_balance))}</strong></td>
    </tr>
  `).join('');

  const html = `
    <div class="print-sheet">
      ${businessHeader(settings, 'Business Interest Report', `Period: ${escapeHtml(formatDate(report.from))} – ${escapeHtml(formatDate(report.to))}<br/>As of: ${escapeHtml(formatDate(report.as_of_date))}`)}

      <div class="print-summary-box">
        <div><div style="font-size:10px;color:#555;">INTEREST RECEIVED</div><div style="font-weight:700;">${escapeHtml(formatINR(report.totals.interest_received))}</div></div>
        <div><div style="font-size:10px;color:#555;">INTEREST PAID</div><div style="font-weight:700;">${escapeHtml(formatINR(report.totals.interest_paid))}</div></div>
        <div><div style="font-size:10px;color:#555;">NET INTEREST</div><div style="font-weight:700;">${escapeHtml(formatINR(report.totals.net_interest_cashflow))}</div></div>
        <div><div style="font-size:10px;color:#555;">PRINCIPAL RECOVERED</div><div style="font-weight:700;">${escapeHtml(formatINR(report.totals.principal_recovered))}</div></div>
      </div>

      <h3 style="margin:12px 0 6px;font-size:13px;">Party-wise Position</h3>
      <table class="print-table">
        <thead>
          <tr>
            <th>Party</th><th class="text-right">Lent Due</th><th class="text-right">Borrowed Due</th>
            <th class="text-right">Int. Earned</th><th class="text-right">Int. Paid</th><th class="text-right">Net Balance</th>
          </tr>
        </thead>
        <tbody>${rows || '<tr><td colspan="6">No records</td></tr>'}</tbody>
      </table>
      <div class="print-footer">${escapeHtml(settings.receipt_footer || '')}</div>
    </div>
  `;
  printHTML(html);
}
