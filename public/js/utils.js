export function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function formatINR(amount, showDecimals = true) {
  const num = Number(amount || 0);
  const abs = Math.abs(num);
  const formatted = abs.toLocaleString('en-IN', {
    minimumFractionDigits: showDecimals ? 2 : 0,
    maximumFractionDigits: showDecimals ? 2 : 0
  });
  return `${num < 0 ? '-' : ''}₹${formatted}`;
}

export function formatDate(iso) {
  if (!iso) return '—';
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(iso));
  if (!m) return String(iso);
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return d.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
}

export function todayISO() {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const day = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function formatRate(rate, unit) {
  const r = Number(rate ?? 0);
  return `${r}% ${unit === 'pa' ? 'p.a.' : 'p.m.'}`;
}

export function formatLoanFormula(loan) {
  const type = loan.interest_type === 'compound' ? `Compound (${loan.compounding.replace('_', '-')})` : 'Simple';
  const basis = loan.rate_unit === 'pa' ? 'Days/365' : 'Days/30';
  return `${type} · ${basis}`;
}

export function toast(message, type = 'info') {
  const container = document.getElementById('toast-container');
  const el = document.createElement('div');
  el.className = `toast${type === 'error' ? ' error' : ''}`;
  el.textContent = message;
  container.appendChild(el);
  setTimeout(() => {
    el.style.opacity = '0';
    el.style.transition = 'opacity 0.25s';
    setTimeout(() => el.remove(), 260);
  }, 3200);
}

export function openModal(title, html, { large = false, onMount = null } = {}) {
  const backdrop = document.getElementById('modal-backdrop');
  const dialog = document.getElementById('modal-dialog');
  document.getElementById('modal-title').textContent = title;
  const body = document.getElementById('modal-body');
  body.innerHTML = html;
  dialog.classList.toggle('modal-lg', Boolean(large));
  backdrop.hidden = false;
  if (typeof onMount === 'function') {
    onMount(body);
  }
}

export function closeModal() {
  const backdrop = document.getElementById('modal-backdrop');
  backdrop.hidden = true;
  document.getElementById('modal-body').innerHTML = '';
}

export function printHTML(html) {
  const root = document.getElementById('print-root');
  root.innerHTML = html;
  window.print();
  // Keep content for slow print preview dialogs briefly, then clear after print
  setTimeout(() => { root.innerHTML = ''; }, 1000);
}

export function buildReminderMessage(loan, settings) {
  const biz = settings.business_name || 'our office';
  const isLent = loan.direction === 'lent';
  const dueStr = loan.due_date ? formatDate(loan.due_date) : 'open-ended';
  const statusNote = loan.calc.is_overdue
    ? `This payment is overdue by ${loan.calc.days_overdue} day${loan.calc.days_overdue === 1 ? '' : 's'}.`
    : `Due date: ${dueStr}.`;
  if (isLent) {
    return `Hello ${loan.party_name}, gentle reminder from ${biz} regarding loan ${loan.loan_code}. As of ${formatDate(loan.calc.as_of_date)}, the pending amount is ${formatINR(loan.calc.total_outstanding)} (Principal: ${formatINR(loan.calc.outstanding_principal)}, Interest: ${formatINR(loan.calc.outstanding_interest)}). ${statusNote} Thank you.`;
  }
  return `Reminder to pay ${loan.party_name} for borrowed loan ${loan.loan_code}: ${formatINR(loan.calc.total_outstanding)} (Principal: ${formatINR(loan.calc.outstanding_principal)}, Interest: ${formatINR(loan.calc.outstanding_interest)}) as of ${formatDate(loan.calc.as_of_date)}. ${statusNote}`;
}
