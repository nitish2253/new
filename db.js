'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { initializeApp, cert, applicationDefault, getApps } = require('firebase-admin/app');
const { getFirestore, FieldValue } = require('firebase-admin/firestore');

// Minimal .env loader for local development (does not override existing env vars)
(function loadLocalEnv() {
  const envPath = path.join(__dirname, '.env');
  if (!fs.existsSync(envPath)) return;
  try {
    const lines = fs.readFileSync(envPath, 'utf8').split(/\r?\n/);
    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (!line || line.startsWith('#')) continue;
      const eq = line.indexOf('=');
      if (eq === -1) continue;
      const key = line.slice(0, eq).trim();
      if (!key || Object.prototype.hasOwnProperty.call(process.env, key)) continue;
      let val = line.slice(eq + 1).trim();
      if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
        val = val.slice(1, -1);
      }
      process.env[key] = val;
    }
  } catch {
    // Ignore unreadable .env files
  }
})();

const COLLECTIONS = {
  settings: 'settings',
  parties: 'parties',
  loans: 'loans',
  rate_changes: 'rate_changes',
  disbursements: 'disbursements',
  payments: 'payments',
  counters: 'counters'
};

const DEFAULT_SETTINGS = {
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

class FirebaseConfigError extends Error {
  constructor(message) {
    super(message);
    this.name = 'FirebaseConfigError';
    this.statusCode = 503;
  }
}

let firestoreInstance = null;
let configuredProjectId = '';

function parseServiceAccountJSON(raw) {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return null;
  let jsonText = trimmed;
  if (!trimmed.startsWith('{')) {
    try {
      jsonText = Buffer.from(trimmed, 'base64').toString('utf8');
    } catch {
      throw new FirebaseConfigError('FIREBASE_SERVICE_ACCOUNT_JSON is neither valid JSON nor valid base64 JSON.');
    }
  }
  try {
    const parsed = JSON.parse(jsonText);
    if (parsed.private_key && typeof parsed.private_key === 'string') {
      parsed.private_key = parsed.private_key.replace(/\\n/g, '\n');
    }
    return parsed;
  } catch (err) {
    throw new FirebaseConfigError(`Invalid FIREBASE_SERVICE_ACCOUNT_JSON: ${err.message}`);
  }
}

function getFirebaseCredential() {
  if (process.env.FIREBASE_SERVICE_ACCOUNT_JSON) {
    const sa = parseServiceAccountJSON(process.env.FIREBASE_SERVICE_ACCOUNT_JSON);
    if (!sa || !sa.project_id || !sa.client_email || !sa.private_key) {
      throw new FirebaseConfigError(
        'FIREBASE_SERVICE_ACCOUNT_JSON must contain project_id, client_email, and private_key.'
      );
    }
    configuredProjectId = sa.project_id;
    return { credential: cert(sa), projectId: sa.project_id };
  }

  const projectId = process.env.FIREBASE_PROJECT_ID;
  const clientEmail = process.env.FIREBASE_CLIENT_EMAIL;
  const privateKeyRaw = process.env.FIREBASE_PRIVATE_KEY;
  if (projectId && clientEmail && privateKeyRaw) {
    const privateKey = privateKeyRaw.replace(/^["']|["']$/g, '').replace(/\\n/g, '\n');
    configuredProjectId = projectId;
    return {
      credential: cert({ projectId, clientEmail, privateKey }),
      projectId
    };
  }

  if (process.env.GOOGLE_APPLICATION_CREDENTIALS) {
    const credPath = path.resolve(process.env.GOOGLE_APPLICATION_CREDENTIALS);
    if (!fs.existsSync(credPath)) {
      throw new FirebaseConfigError(
        `GOOGLE_APPLICATION_CREDENTIALS file not found at ${credPath}`
      );
    }
    try {
      const sa = JSON.parse(fs.readFileSync(credPath, 'utf8'));
      configuredProjectId = sa.project_id || projectId || '';
    } catch {
      configuredProjectId = projectId || '';
    }
    return {
      credential: applicationDefault(),
      projectId: configuredProjectId || undefined
    };
  }

  throw new FirebaseConfigError(
    'Firebase is not configured. Set FIREBASE_SERVICE_ACCOUNT_JSON (or FIREBASE_PROJECT_ID, FIREBASE_CLIENT_EMAIL, FIREBASE_PRIVATE_KEY) in your environment variables.'
  );
}

function getDb() {
  if (firestoreInstance) return firestoreInstance;

  const { credential, projectId } = getFirebaseCredential();
  const app = getApps().length > 0
    ? getApps()[0]
    : initializeApp(projectId ? { credential, projectId } : { credential });

  const databaseId = process.env.FIREBASE_DATABASE_ID ? process.env.FIREBASE_DATABASE_ID.trim() : '';
  firestoreInstance = databaseId ? getFirestore(app, databaseId) : getFirestore(app);
  try {
    firestoreInstance.settings({ ignoreUndefinedProperties: true });
  } catch {
    // settings() may throw if Firestore was already started in the same process
  }
  return firestoreInstance;
}

function getStorageInfo() {
  const databaseId = process.env.FIREBASE_DATABASE_ID ? process.env.FIREBASE_DATABASE_ID.trim() : '(default)';
  let configured = false;
  let projectId = configuredProjectId || process.env.FIREBASE_PROJECT_ID || '';
  if (process.env.FIREBASE_SERVICE_ACCOUNT_JSON) {
    try {
      const sa = parseServiceAccountJSON(process.env.FIREBASE_SERVICE_ACCOUNT_JSON);
      configured = Boolean(sa && sa.project_id && sa.client_email && sa.private_key);
      if (sa && sa.project_id) projectId = sa.project_id;
    } catch {
      configured = false;
    }
  } else if (process.env.FIREBASE_PROJECT_ID && process.env.FIREBASE_CLIENT_EMAIL && process.env.FIREBASE_PRIVATE_KEY) {
    configured = true;
  } else if (process.env.GOOGLE_APPLICATION_CREDENTIALS && fs.existsSync(path.resolve(process.env.GOOGLE_APPLICATION_CREDENTIALS))) {
    configured = true;
    if (!projectId) {
      try {
        const sa = JSON.parse(fs.readFileSync(path.resolve(process.env.GOOGLE_APPLICATION_CREDENTIALS), 'utf8'));
        if (sa && sa.project_id) projectId = sa.project_id;
      } catch {
        // Leave projectId blank if file cannot be parsed
      }
    }
  }
  return {
    provider: 'firebase-firestore',
    configured,
    project_id: projectId,
    database_id: databaseId,
    label: configured
      ? `Firebase Firestore (${projectId || 'connected'}${databaseId !== '(default)' ? ` / ${databaseId}` : ''})`
      : 'Firebase Firestore (not configured)'
  };
}

function nowISO() {
  return new Date().toISOString();
}

function docToData(doc) {
  return doc && doc.exists ? doc.data() : null;
}

function sortByIdAsc(a, b) {
  return Number(a.id || 0) - Number(b.id || 0);
}

function sortByIdDesc(a, b) {
  return Number(b.id || 0) - Number(a.id || 0);
}

function sortByDateAscThenId(field) {
  return (a, b) => {
    const da = String(a[field] || '');
    const db = String(b[field] || '');
    if (da < db) return -1;
    if (da > db) return 1;
    return Number(a.id || 0) - Number(b.id || 0);
  };
}

function sortByDateDescThenId(field) {
  return (a, b) => {
    const da = String(a[field] || '');
    const db = String(b[field] || '');
    if (da < db) return 1;
    if (da > db) return -1;
    return Number(b.id || 0) - Number(a.id || 0);
  };
}

async function allocateId(collectionName) {
  const firestore = getDb();
  const counterRef = firestore.collection(COLLECTIONS.counters).doc(collectionName);
  return firestore.runTransaction(async (tx) => {
    const snap = await tx.get(counterRef);
    const nextId = snap.exists && Number.isFinite(Number(snap.data().next_id))
      ? Number(snap.data().next_id)
      : 1;
    tx.set(counterRef, { next_id: nextId + 1 }, { merge: true });
    return nextId;
  });
}

async function commitOpsInChunks(ops, chunkSize = 400) {
  if (!ops.length) return;
  const firestore = getDb();
  for (let i = 0; i < ops.length; i += chunkSize) {
    const batch = firestore.batch();
    const slice = ops.slice(i, i + chunkSize);
    for (const op of slice) {
      if (op.type === 'set') {
        batch.set(op.ref, op.data);
      } else if (op.type === 'update') {
        batch.update(op.ref, op.data);
      } else if (op.type === 'delete') {
        batch.delete(op.ref);
      }
    }
    await batch.commit();
  }
}

async function fetchCollection(name) {
  const snap = await getDb().collection(name).get();
  return snap.docs.map((d) => d.data());
}

// ---- Settings ----
async function getSettings() {
  const rows = await fetchCollection(COLLECTIONS.settings);
  const obj = { ...DEFAULT_SETTINGS };
  for (const row of rows) {
    if (row && row.key !== undefined) {
      obj[row.key] = String(row.value ?? '');
    }
  }
  obj.default_day_count = 'actual';
  return obj;
}

async function updateSettings(updates) {
  const firestore = getDb();
  const ops = [];
  for (const [key, val] of Object.entries(updates || {})) {
    const cleanKey = String(key);
    const cleanVal = cleanKey === 'default_day_count' ? 'actual' : String(val ?? '');
    ops.push({
      type: 'set',
      ref: firestore.collection(COLLECTIONS.settings).doc(cleanKey),
      data: { key: cleanKey, value: cleanVal }
    });
  }
  await commitOpsInChunks(ops);
  return getSettings();
}

// ---- Code generators ----
async function nextLoanCode(direction) {
  const prefix = direction === 'lent' ? 'LN' : 'BR';
  const loans = await fetchCollection(COLLECTIONS.loans);
  let maxNum = 0;
  for (const l of loans) {
    const code = String(l.loan_code || '');
    if (!code.startsWith(`${prefix}-`)) continue;
    const num = parseInt(code.split('-')[1], 10);
    if (!Number.isNaN(num) && num > maxNum) maxNum = num;
  }
  return `${prefix}-${String(maxNum + 1).padStart(4, '0')}`;
}

async function nextReceiptNo() {
  const payments = await fetchCollection(COLLECTIONS.payments);
  let maxNum = 0;
  for (const py of payments) {
    const code = String(py.receipt_no || '');
    if (!code.startsWith('RCP-')) continue;
    const num = parseInt(code.split('-')[1], 10);
    if (!Number.isNaN(num) && num > maxNum) maxNum = num;
  }
  return `RCP-${String(maxNum + 1).padStart(4, '0')}`;
}

// ---- Bulk Snapshot Helper (1 parallel round-trip for dashboards/lists/reports) ----
async function getAllDataSnapshot() {
  const [parties, loans, rateChanges, disbursements, payments] = await Promise.all([
    fetchCollection(COLLECTIONS.parties),
    fetchCollection(COLLECTIONS.loans),
    fetchCollection(COLLECTIONS.rate_changes),
    fetchCollection(COLLECTIONS.disbursements),
    fetchCollection(COLLECTIONS.payments)
  ]);

  parties.sort((a, b) => String(a.name || '').localeCompare(String(b.name || ''), undefined, { sensitivity: 'base' }));
  loans.sort(sortByIdDesc);
  rateChanges.sort(sortByDateAscThenId('effective_date'));
  disbursements.sort(sortByDateAscThenId('date'));
  payments.sort(sortByDateAscThenId('date'));

  const partyMap = new Map(parties.map((pt) => [Number(pt.id), pt]));
  const ratesByLoan = new Map();
  const disbByLoan = new Map();
  const payByLoan = new Map();

  for (const r of rateChanges) {
    const lid = Number(r.loan_id);
    if (!ratesByLoan.has(lid)) ratesByLoan.set(lid, []);
    ratesByLoan.get(lid).push(r);
  }
  for (const d of disbursements) {
    const lid = Number(d.loan_id);
    if (!disbByLoan.has(lid)) disbByLoan.set(lid, []);
    disbByLoan.get(lid).push(d);
  }
  for (const py of payments) {
    const lid = Number(py.loan_id);
    if (!payByLoan.has(lid)) payByLoan.set(lid, []);
    payByLoan.get(lid).push(py);
  }

  const joinedLoans = loans.map((l) => {
    const pt = partyMap.get(Number(l.party_id));
    const lp = l.lender_id ? partyMap.get(Number(l.lender_id)) : null;
    return {
      ...l,
      day_count: 'actual',
      party_name: pt ? pt.name : '',
      party_phone: pt ? pt.phone || '' : '',
      party_address: pt ? pt.address || '' : '',
      party_city: pt ? pt.city || '' : '',
      lender_name: lp ? lp.name : '',
      lender_phone: lp ? lp.phone || '' : ''
    };
  });

  return {
    parties,
    loans: joinedLoans,
    rateChanges,
    disbursements,
    payments,
    partyMap,
    ratesByLoan,
    disbByLoan,
    payByLoan
  };
}

// ---- Parties ----
async function listParties() {
  const parties = await fetchCollection(COLLECTIONS.parties);
  parties.sort((a, b) => String(a.name || '').localeCompare(String(b.name || ''), undefined, { sensitivity: 'base' }));
  return parties;
}

async function getPartyById(id) {
  const doc = await getDb().collection(COLLECTIONS.parties).doc(String(Number(id))).get();
  return docToData(doc);
}

async function createParty(data) {
  const id = await allocateId(COLLECTIONS.parties);
  const record = {
    id,
    name: String(data.name || '').trim(),
    phone: String(data.phone || '').trim(),
    email: String(data.email || '').trim(),
    address: String(data.address || '').trim(),
    city: String(data.city || '').trim(),
    party_type: ['customer', 'lender', 'both'].includes(data.party_type) ? data.party_type : 'both',
    id_proof: String(data.id_proof || '').trim(),
    notes: String(data.notes || '').trim(),
    created_at: nowISO()
  };
  await getDb().collection(COLLECTIONS.parties).doc(String(id)).set(record);
  return record;
}

async function updateParty(id, data) {
  const partyId = Number(id);
  const ref = getDb().collection(COLLECTIONS.parties).doc(String(partyId));
  const existing = docToData(await ref.get());
  if (!existing) return null;
  const updated = {
    ...existing,
    name: String(data.name ?? existing.name).trim(),
    phone: String(data.phone ?? existing.phone).trim(),
    email: String(data.email ?? existing.email).trim(),
    address: String(data.address ?? existing.address).trim(),
    city: String(data.city ?? existing.city).trim(),
    party_type: ['customer', 'lender', 'both'].includes(data.party_type) ? data.party_type : existing.party_type,
    id_proof: String(data.id_proof ?? existing.id_proof).trim(),
    notes: String(data.notes ?? existing.notes).trim()
  };
  await ref.set(updated);
  return updated;
}

async function deleteParty(id) {
  const partyId = Number(id);
  const firestore = getDb();
  const partyRef = firestore.collection(COLLECTIONS.parties).doc(String(partyId));
  const existing = docToData(await partyRef.get());
  if (!existing) return false;

  const [ownedLoansSnap, lenderLoansSnap] = await Promise.all([
    firestore.collection(COLLECTIONS.loans).where('party_id', '==', partyId).get(),
    firestore.collection(COLLECTIONS.loans).where('lender_id', '==', partyId).get()
  ]);

  const ops = [{ type: 'delete', ref: partyRef }];
  const deletedLoanIds = new Set();

  for (const loanDoc of ownedLoansSnap.docs) {
    const loanId = Number(loanDoc.data().id);
    deletedLoanIds.add(loanId);
    ops.push({ type: 'delete', ref: loanDoc.ref });
    const [ratesSnap, disbSnap, paySnap] = await Promise.all([
      firestore.collection(COLLECTIONS.rate_changes).where('loan_id', '==', loanId).get(),
      firestore.collection(COLLECTIONS.disbursements).where('loan_id', '==', loanId).get(),
      firestore.collection(COLLECTIONS.payments).where('loan_id', '==', loanId).get()
    ]);
    for (const d of ratesSnap.docs) ops.push({ type: 'delete', ref: d.ref });
    for (const d of disbSnap.docs) ops.push({ type: 'delete', ref: d.ref });
    for (const d of paySnap.docs) ops.push({ type: 'delete', ref: d.ref });
  }

  for (const loanDoc of lenderLoansSnap.docs) {
    const loanId = Number(loanDoc.data().id);
    if (!deletedLoanIds.has(loanId)) {
      ops.push({ type: 'update', ref: loanDoc.ref, data: { lender_id: null } });
    }
  }

  await commitOpsInChunks(ops);
  return true;
}

// ---- Loans ----
async function getLoanRelations(loanId) {
  const lid = Number(loanId);
  const firestore = getDb();
  const [ratesSnap, disbSnap, paySnap] = await Promise.all([
    firestore.collection(COLLECTIONS.rate_changes).where('loan_id', '==', lid).get(),
    firestore.collection(COLLECTIONS.disbursements).where('loan_id', '==', lid).get(),
    firestore.collection(COLLECTIONS.payments).where('loan_id', '==', lid).get()
  ]);
  return {
    rateChanges: ratesSnap.docs.map((d) => d.data()).sort(sortByDateAscThenId('effective_date')),
    disbursements: disbSnap.docs.map((d) => d.data()).sort(sortByDateAscThenId('date')),
    payments: paySnap.docs.map((d) => d.data()).sort(sortByDateAscThenId('date'))
  };
}

async function getRawLoanById(id) {
  const doc = await getDb().collection(COLLECTIONS.loans).doc(String(Number(id))).get();
  return docToData(doc);
}

async function getLoanById(id) {
  const loan = await getRawLoanById(id);
  if (!loan) return null;
  const [party, lender] = await Promise.all([
    getPartyById(loan.party_id),
    loan.lender_id ? getPartyById(loan.lender_id) : Promise.resolve(null)
  ]);
  return {
    ...loan,
    day_count: 'actual',
    party_name: party ? party.name : '',
    party_phone: party ? party.phone || '' : '',
    party_address: party ? party.address || '' : '',
    party_city: party ? party.city || '' : '',
    lender_name: lender ? lender.name : '',
    lender_phone: lender ? lender.phone || '' : ''
  };
}

async function createLoan(data) {
  const id = await allocateId(COLLECTIONS.loans);
  const loanCode = String(data.loan_code || '').trim() || await nextLoanCode(data.direction);
  const record = {
    id,
    loan_code: loanCode,
    party_id: Number(data.party_id),
    lender_id: data.lender_id ? Number(data.lender_id) : null,
    direction: data.direction === 'borrowed' ? 'borrowed' : 'lent',
    principal: Number(data.principal),
    interest_type: data.interest_type === 'compound' ? 'compound' : 'simple',
    rate: Number(data.rate),
    rate_unit: data.rate_unit === 'pa' ? 'pa' : 'pm',
    compounding: ['monthly', 'quarterly', 'half_yearly', 'yearly'].includes(data.compounding) ? data.compounding : 'monthly',
    day_count: 'actual',
    start_date: String(data.start_date),
    due_date: data.due_date || null,
    status: 'active',
    closed_date: null,
    collateral: String(data.collateral || '').trim(),
    notes: String(data.notes || '').trim(),
    created_at: nowISO()
  };
  await getDb().collection(COLLECTIONS.loans).doc(String(id)).set(record);
  return getLoanById(id);
}

async function updateLoan(id, updates) {
  const loanId = Number(id);
  const ref = getDb().collection(COLLECTIONS.loans).doc(String(loanId));
  const existing = docToData(await ref.get());
  if (!existing) return null;
  const updated = {
    ...existing,
    ...updates,
    id: loanId,
    day_count: 'actual'
  };
  await ref.set(updated);
  return getLoanById(loanId);
}

async function deleteLoan(id) {
  const loanId = Number(id);
  const firestore = getDb();
  const ref = firestore.collection(COLLECTIONS.loans).doc(String(loanId));
  const existing = docToData(await ref.get());
  if (!existing) return false;

  const [ratesSnap, disbSnap, paySnap] = await Promise.all([
    firestore.collection(COLLECTIONS.rate_changes).where('loan_id', '==', loanId).get(),
    firestore.collection(COLLECTIONS.disbursements).where('loan_id', '==', loanId).get(),
    firestore.collection(COLLECTIONS.payments).where('loan_id', '==', loanId).get()
  ]);

  const ops = [{ type: 'delete', ref }];
  for (const d of ratesSnap.docs) ops.push({ type: 'delete', ref: d.ref });
  for (const d of disbSnap.docs) ops.push({ type: 'delete', ref: d.ref });
  for (const d of paySnap.docs) ops.push({ type: 'delete', ref: d.ref });
  await commitOpsInChunks(ops);
  return true;
}

// ---- Rate Changes ----
async function addRateChange(data) {
  const id = await allocateId(COLLECTIONS.rate_changes);
  const record = {
    id,
    loan_id: Number(data.loan_id),
    effective_date: String(data.effective_date),
    rate: Number(data.rate),
    rate_unit: data.rate_unit === 'pa' ? 'pa' : 'pm',
    notes: String(data.notes || '').trim(),
    created_at: nowISO()
  };
  await getDb().collection(COLLECTIONS.rate_changes).doc(String(id)).set(record);
  return record;
}

async function deleteRateChange(id) {
  await getDb().collection(COLLECTIONS.rate_changes).doc(String(Number(id))).delete();
}

// ---- Disbursements ----
async function addDisbursement(data) {
  const id = await allocateId(COLLECTIONS.disbursements);
  const record = {
    id,
    loan_id: Number(data.loan_id),
    date: String(data.date),
    amount: Number(data.amount),
    payment_mode: String(data.payment_mode || 'Cash').trim(),
    reference_no: String(data.reference_no || '').trim(),
    notes: String(data.notes || '').trim(),
    created_at: nowISO()
  };
  await getDb().collection(COLLECTIONS.disbursements).doc(String(id)).set(record);
  return record;
}

async function deleteDisbursement(id) {
  await getDb().collection(COLLECTIONS.disbursements).doc(String(Number(id))).delete();
}

// ---- Payments ----
async function listPayments() {
  const snap = await getAllDataSnapshot();
  const loanMap = new Map(snap.loans.map((l) => [Number(l.id), l]));
  return [...snap.payments]
    .sort(sortByDateDescThenId('date'))
    .map((py) => {
      const l = loanMap.get(Number(py.loan_id));
      return {
        ...py,
        loan_code: l ? l.loan_code : '',
        direction: l ? l.direction : 'lent',
        party_id: l ? l.party_id : null,
        party_name: l ? l.party_name : ''
      };
    });
}

async function addPayment(data) {
  const id = await allocateId(COLLECTIONS.payments);
  const receiptNo = String(data.receipt_no || '').trim() || await nextReceiptNo();
  const record = {
    id,
    receipt_no: receiptNo,
    loan_id: Number(data.loan_id),
    date: String(data.date),
    total_amount: Number(data.total_amount),
    interest_paid: Number(data.interest_paid || 0),
    principal_paid: Number(data.principal_paid || 0),
    payment_mode: String(data.payment_mode || 'Cash').trim(),
    reference_no: String(data.reference_no || '').trim(),
    notes: String(data.notes || '').trim(),
    created_at: nowISO()
  };
  await getDb().collection(COLLECTIONS.payments).doc(String(id)).set(record);
  return record;
}

async function deletePayment(id) {
  await getDb().collection(COLLECTIONS.payments).doc(String(Number(id))).delete();
}

// ---- Backup & Restore ----
async function exportBackup() {
  const [settingsObj, parties, loans, rateChanges, disbursements, payments] = await Promise.all([
    getSettings(),
    fetchCollection(COLLECTIONS.parties),
    fetchCollection(COLLECTIONS.loans),
    fetchCollection(COLLECTIONS.rate_changes),
    fetchCollection(COLLECTIONS.disbursements),
    fetchCollection(COLLECTIONS.payments)
  ]);

  const settings = Object.entries(settingsObj)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([key, value]) => ({ key, value }));

  return {
    app: 'ByajKhata',
    version: 1,
    exported_at: nowISO(),
    data: {
      settings,
      parties: parties.sort(sortByIdAsc),
      loans: loans.sort(sortByIdAsc),
      rate_changes: rateChanges.sort(sortByIdAsc),
      disbursements: disbursements.sort(sortByIdAsc),
      payments: payments.sort(sortByIdAsc)
    }
  };
}

function maxIdOf(rows) {
  let max = 0;
  for (const r of rows) {
    const n = Number(r && r.id);
    if (Number.isFinite(n) && n > max) max = n;
  }
  return max;
}

async function restoreBackup(payload) {
  if (!payload || typeof payload !== 'object' || !payload.data) {
    throw new Error('Invalid backup format: missing data object.');
  }
  const {
    settings = [],
    parties = [],
    loans = [],
    rate_changes = [],
    disbursements = [],
    payments = []
  } = payload.data;

  if (!Array.isArray(parties) || !Array.isArray(loans) || !Array.isArray(payments)) {
    throw new Error('Invalid backup format: expected arrays for parties, loans, and payments.');
  }

  const firestore = getDb();
  const clearNames = [
    COLLECTIONS.payments,
    COLLECTIONS.disbursements,
    COLLECTIONS.rate_changes,
    COLLECTIONS.loans,
    COLLECTIONS.parties,
    COLLECTIONS.settings
  ];

  // 1. Delete existing docs
  const existingSnaps = await Promise.all(clearNames.map((name) => firestore.collection(name).get()));
  const deleteOps = [];
  for (const snap of existingSnaps) {
    for (const d of snap.docs) {
      deleteOps.push({ type: 'delete', ref: d.ref });
    }
  }
  await commitOpsInChunks(deleteOps);

  // 2. Write restored docs
  const writeOps = [];
  const mergedSettings = new Map(Object.entries(DEFAULT_SETTINGS));
  for (const r of settings) {
    if (r && r.key !== undefined) {
      mergedSettings.set(String(r.key), String(r.value ?? ''));
    }
  }
  mergedSettings.set('default_day_count', 'actual');
  for (const [key, value] of mergedSettings.entries()) {
    writeOps.push({
      type: 'set',
      ref: firestore.collection(COLLECTIONS.settings).doc(key),
      data: { key, value }
    });
  }

  for (const r of parties) {
    const id = Number(r.id);
    writeOps.push({
      type: 'set',
      ref: firestore.collection(COLLECTIONS.parties).doc(String(id)),
      data: {
        id,
        name: String(r.name || ''),
        phone: String(r.phone || ''),
        email: String(r.email || ''),
        address: String(r.address || ''),
        city: String(r.city || ''),
        party_type: r.party_type || 'both',
        id_proof: String(r.id_proof || ''),
        notes: String(r.notes || ''),
        created_at: r.created_at || nowISO()
      }
    });
  }

  for (const r of loans) {
    const id = Number(r.id);
    writeOps.push({
      type: 'set',
      ref: firestore.collection(COLLECTIONS.loans).doc(String(id)),
      data: {
        id,
        loan_code: String(r.loan_code),
        party_id: Number(r.party_id),
        lender_id: r.lender_id ? Number(r.lender_id) : null,
        direction: r.direction === 'borrowed' ? 'borrowed' : 'lent',
        principal: Number(r.principal),
        interest_type: r.interest_type === 'compound' ? 'compound' : 'simple',
        rate: Number(r.rate),
        rate_unit: r.rate_unit === 'pa' ? 'pa' : 'pm',
        compounding: r.compounding || 'monthly',
        day_count: 'actual',
        start_date: String(r.start_date),
        due_date: r.due_date || null,
        status: r.status === 'closed' ? 'closed' : 'active',
        closed_date: r.closed_date || null,
        collateral: String(r.collateral || ''),
        notes: String(r.notes || ''),
        created_at: r.created_at || nowISO()
      }
    });
  }

  for (const r of rate_changes) {
    const id = Number(r.id);
    writeOps.push({
      type: 'set',
      ref: firestore.collection(COLLECTIONS.rate_changes).doc(String(id)),
      data: {
        id,
        loan_id: Number(r.loan_id),
        effective_date: String(r.effective_date),
        rate: Number(r.rate),
        rate_unit: r.rate_unit === 'pa' ? 'pa' : 'pm',
        notes: String(r.notes || ''),
        created_at: r.created_at || nowISO()
      }
    });
  }

  for (const r of disbursements) {
    const id = Number(r.id);
    writeOps.push({
      type: 'set',
      ref: firestore.collection(COLLECTIONS.disbursements).doc(String(id)),
      data: {
        id,
        loan_id: Number(r.loan_id),
        date: String(r.date),
        amount: Number(r.amount),
        payment_mode: String(r.payment_mode || 'Cash'),
        reference_no: String(r.reference_no || ''),
        notes: String(r.notes || ''),
        created_at: r.created_at || nowISO()
      }
    });
  }

  for (const r of payments) {
    const id = Number(r.id);
    writeOps.push({
      type: 'set',
      ref: firestore.collection(COLLECTIONS.payments).doc(String(id)),
      data: {
        id,
        receipt_no: String(r.receipt_no),
        loan_id: Number(r.loan_id),
        date: String(r.date),
        total_amount: Number(r.total_amount),
        interest_paid: Number(r.interest_paid || 0),
        principal_paid: Number(r.principal_paid || 0),
        payment_mode: String(r.payment_mode || 'Cash'),
        reference_no: String(r.reference_no || ''),
        notes: String(r.notes || ''),
        created_at: r.created_at || nowISO()
      }
    });
  }

  // 3. Reset auto-increment counters safely above restored IDs
  const counterTargets = {
    [COLLECTIONS.parties]: maxIdOf(parties) + 1,
    [COLLECTIONS.loans]: maxIdOf(loans) + 1,
    [COLLECTIONS.rate_changes]: maxIdOf(rate_changes) + 1,
    [COLLECTIONS.disbursements]: maxIdOf(disbursements) + 1,
    [COLLECTIONS.payments]: maxIdOf(payments) + 1
  };
  for (const [name, nextId] of Object.entries(counterTargets)) {
    writeOps.push({
      type: 'set',
      ref: firestore.collection(COLLECTIONS.counters).doc(name),
      data: { next_id: nextId }
    });
  }

  await commitOpsInChunks(writeOps);

  return {
    parties: parties.length,
    loans: loans.length,
    rate_changes: rate_changes.length,
    disbursements: disbursements.length,
    payments: payments.length
  };
}

// ---- Sample Data ----
async function loadSampleData() {
  const existing = await getDb().collection(COLLECTIONS.parties).limit(1).get();
  if (!existing.empty) {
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

  const p1 = await createParty({ name: 'Rajesh Sharma', phone: '9820112233', email: 'rajesh@example.com', address: '14 Station Road', city: 'Jaipur', party_type: 'customer', id_proof: 'PAN-ABCDE1234F', notes: 'Hardware shop owner, regular borrower' });
  const p2 = await createParty({ name: 'Meena Gupta', phone: '9811445566', address: '22 Civil Lines', city: 'Jaipur', party_type: 'lender', notes: 'Private family financier' });
  const p3 = await createParty({ name: 'Suresh Patel', phone: '9898776655', email: 'suresh.p@example.com', address: '7 Market Yard', city: 'Ahmedabad', party_type: 'both', notes: 'Wholesale supplier & occasional borrower' });
  const p4 = await createParty({ name: 'Anil Verma', phone: '9765001122', address: '88 Nehru Nagar', city: 'Indore', party_type: 'customer', notes: 'Textile trader' });

  const l1 = await createLoan({ loan_code: 'LN-0001', party_id: p1.id, direction: 'lent', principal: 200000, interest_type: 'simple', rate: 2.0, rate_unit: 'pm', compounding: 'monthly', start_date: offsetDays(-180), due_date: offsetDays(10), collateral: 'Post-dated cheque #441201', notes: 'Shop renovation working capital' });
  const l2 = await createLoan({ loan_code: 'LN-0002', party_id: p4.id, direction: 'lent', principal: 150000, interest_type: 'compound', rate: 1.75, rate_unit: 'pm', compounding: 'monthly', start_date: offsetDays(-120), due_date: offsetDays(-12), collateral: 'Gold ring pledged (12g)', notes: 'Festival inventory purchase' });
  const l3 = await createLoan({ loan_code: 'BR-0001', party_id: p2.id, direction: 'borrowed', principal: 300000, interest_type: 'simple', rate: 12.0, rate_unit: 'pa', compounding: 'yearly', start_date: offsetDays(-210), due_date: offsetDays(155), notes: 'Business expansion fund' });
  const l4 = await createLoan({ loan_code: 'BR-0002', party_id: p3.id, direction: 'borrowed', principal: 100000, interest_type: 'compound', rate: 15.0, rate_unit: 'pa', compounding: 'quarterly', start_date: offsetDays(-90), due_date: offsetDays(5), notes: 'Short-term credit line' });
  await createLoan({ loan_code: 'LN-0003', party_id: p3.id, direction: 'lent', principal: 75000, interest_type: 'simple', rate: 1.5, rate_unit: 'pm', compounding: 'monthly', start_date: offsetDays(-60), due_date: offsetDays(30), notes: 'Freight advance' });

  await Promise.all([
    addRateChange({ loan_id: l1.id, effective_date: offsetDays(-90), rate: 2.25, rate_unit: 'pm', notes: 'Revised rate after 3 months as agreed' }),
    addRateChange({ loan_id: l3.id, effective_date: offsetDays(-60), rate: 13.5, rate_unit: 'pa', notes: 'Rate aligned with bank lending revision' }),
    addDisbursement({ loan_id: l1.id, date: offsetDays(-120), amount: 50000, payment_mode: 'UPI', reference_no: 'UPI-882910', notes: 'Additional stock requirement' }),
    addPayment({ receipt_no: 'RCP-0001', loan_id: l1.id, date: offsetDays(-100), total_amount: 35000, interest_paid: 10000, principal_paid: 25000, payment_mode: 'Bank Transfer', reference_no: 'IMPS-109283', notes: 'First part repayment' }),
    addPayment({ receipt_no: 'RCP-0002', loan_id: l3.id, date: offsetDays(-120), total_amount: 25000, interest_paid: 9000, principal_paid: 16000, payment_mode: 'Bank Transfer', reference_no: 'NEFT-445512', notes: 'Quarterly interest + small principal' }),
    addPayment({ receipt_no: 'RCP-0003', loan_id: l2.id, date: offsetDays(-60), total_amount: 5250, interest_paid: 5250, principal_paid: 0, payment_mode: 'Cash', notes: 'Two months interest paid' }),
    addPayment({ receipt_no: 'RCP-0004', loan_id: l4.id, date: offsetDays(-30), total_amount: 10000, interest_paid: 2500, principal_paid: 7500, payment_mode: 'UPI', reference_no: 'UPI-331199', notes: 'Partial payment' })
  ]);
}

module.exports = {
  FieldValue,
  FirebaseConfigError,
  getDb,
  getStorageInfo,
  getSettings,
  updateSettings,
  nextLoanCode,
  nextReceiptNo,
  getAllDataSnapshot,
  listParties,
  getPartyById,
  createParty,
  updateParty,
  deleteParty,
  getLoanRelations,
  getRawLoanById,
  getLoanById,
  createLoan,
  updateLoan,
  deleteLoan,
  addRateChange,
  deleteRateChange,
  addDisbursement,
  deleteDisbursement,
  listPayments,
  addPayment,
  deletePayment,
  exportBackup,
  restoreBackup,
  loadSampleData
};
