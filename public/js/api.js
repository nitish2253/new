async function request(url, options = {}) {
  const opts = {
    headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
    ...options
  };
  const res = await fetch(url, opts);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error || `Request failed (${res.status})`);
  }
  return data;
}

export const api = {
  dashboard: (asOf) => request(`/api/dashboard?as_of=${encodeURIComponent(asOf)}`),
  getParties: (asOf) => request(`/api/parties?as_of=${encodeURIComponent(asOf)}`),
  getParty: (id, asOf) => request(`/api/parties/${id}?as_of=${encodeURIComponent(asOf)}`),
  createParty: (body) => request('/api/parties', { method: 'POST', body: JSON.stringify(body) }),
  updateParty: (id, body) => request(`/api/parties/${id}`, { method: 'PUT', body: JSON.stringify(body) }),
  deleteParty: (id) => request(`/api/parties/${id}`, { method: 'DELETE' }),

  getLoans: (asOf) => request(`/api/loans?as_of=${encodeURIComponent(asOf)}`),
  getLoan: (id, asOf) => request(`/api/loans/${id}?as_of=${encodeURIComponent(asOf)}`),
  createLoan: (body) => request('/api/loans', { method: 'POST', body: JSON.stringify(body) }),
  updateLoan: (id, body) => request(`/api/loans/${id}`, { method: 'PUT', body: JSON.stringify(body) }),
  deleteLoan: (id) => request(`/api/loans/${id}`, { method: 'DELETE' }),
  quoteLoan: (id, date) => request(`/api/loans/${id}/quote?date=${encodeURIComponent(date)}`),

  addRateChange: (loanId, body) => request(`/api/loans/${loanId}/rates`, { method: 'POST', body: JSON.stringify(body) }),
  deleteRateChange: (id) => request(`/api/rates/${id}`, { method: 'DELETE' }),

  addDisbursement: (loanId, body) => request(`/api/loans/${loanId}/disbursements`, { method: 'POST', body: JSON.stringify(body) }),
  deleteDisbursement: (id) => request(`/api/disbursements/${id}`, { method: 'DELETE' }),

  getPayments: () => request('/api/payments'),
  addPayment: (loanId, body) => request(`/api/loans/${loanId}/payments`, { method: 'POST', body: JSON.stringify(body) }),
  deletePayment: (id) => request(`/api/payments/${id}`, { method: 'DELETE' }),

  calculatePreview: (body) => request('/api/calculate-preview', { method: 'POST', body: JSON.stringify(body) }),

  reportsSummary: (from, to, asOf) =>
    request(`/api/reports/summary?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}&as_of=${encodeURIComponent(asOf)}`),

  getSettings: () => request('/api/settings'),
  saveSettings: (body) => request('/api/settings', { method: 'PUT', body: JSON.stringify(body) }),
  restoreBackup: (payload) => request('/api/restore', { method: 'POST', body: JSON.stringify(payload) }),
  loadSampleData: () => request('/api/sample-data', { method: 'POST' })
};
