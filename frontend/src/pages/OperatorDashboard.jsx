import React, { useState, useEffect } from 'react';
import axios from 'axios';
import ShopQrPanel from '../components/ShopQrPanel';
import { io } from 'socket.io-client';
const API_URL = import.meta.env.VITE_API_URL || 'http://localhost:5000';
const socket = io(API_URL);
const PAGE_TITLES = {
  queue: 'Waiting queue',
  lookup: 'Token lookup',
  walkin: 'Walk-in & headcount',
  exceptions: 'Breaks & exceptions',
  rules: 'Hours & queue rules',
  reports: 'Daily & historical reports',
  qr: 'Shop QR code'
};
function formatDateDMY(value, includeTime = false) {
  if (!value) return '—';
  const normalized = /^\d{4}-\d{2}-\d{2}$/.test(value) ? `${value}T00:00:00+05:30` : value;
  const date = new Date(normalized);
  if (Number.isNaN(date.getTime())) return value;
  const datePart = new Intl.DateTimeFormat('en-IN', {
    timeZone: 'Asia/Kolkata',
    day: '2-digit',
    month: '2-digit',
    year: 'numeric'
  }).format(date);
  if (!includeTime) return datePart;
  const timePart = new Intl.DateTimeFormat('en-IN', {
    timeZone: 'Asia/Kolkata',
    hour: '2-digit',
    minute: '2-digit',
    hour12: true
  }).format(date);
  return `${datePart}, ${timePart}`;
}
export default function OperatorDashboard({ auth }) {
  const shopId = auth.user.shopId;
  const storageKey = `sq_staff_lookup_${shopId}`;
  const headers = { Authorization: `Bearer ${auth.token}` };
  const [queueData, setQueueData] = useState(null);
  const [activeNav, setActiveNav] = useState('queue');
  const [presenceFilter, setPresenceFilter] = useState('ALL');
  const [tableSearch, setTableSearch] = useState('');
  const [walkinName, setWalkinName] = useState('');
  const [walkinRef, setWalkinRef] = useState('');
  const [physicalCount, setPhysicalCount] = useState(0);
  const [lookupRef, setLookupRef] = useState(() => sessionStorage.getItem(storageKey) || '');
  const [trackedToken, setTrackedToken] = useState(null);
  const [breakReason, setBreakReason] = useState('Lunch / stock verification break');
  const [exceptionForm, setExceptionForm] = useState({
    token_ref: '',
    exception_type: 'NO_SHOW',
    note: ''
  });
  const [rulesForm, setRulesForm] = useState({
    service_hours: '08:00-13:00, 16:00-20:00',
    counter_count: 1,
    remote_arrival_deadline_mins: 20,
    max_daily_tokens: 200
  });
  const [reports, setReports] = useState(null);
  const [msg, setMsg] = useState('');
  const [error, setError] = useState('');
  const openTab = (tabName) => {
    setActiveNav(tabName);
    window.scrollTo({ top: 0, behavior: 'auto' });
  };
  const loadReports = async () => {
    if (!shopId) return;
    try {
      const res = await axios.get(`${API_URL}/api/operator/shops/${shopId}/reports`, { headers });
      setReports(res.data);
    } catch (err) {
      setError(err.response?.data?.error || 'Could not load reports.');
    }
  };
  const fetchTrackedToken = async (refValue) => {
    const clean = refValue.trim().toUpperCase();
    if (!clean || !shopId) return;
    try {
      const res = await axios.get(
        `${API_URL}/api/staff/shops/${shopId}/tokens/lookup/${encodeURIComponent(clean)}`,
        { headers }
      );
      sessionStorage.setItem(storageKey, clean);
      setTrackedToken(res.data.token);
      setError('');
    } catch (err) {
      setTrackedToken(null);
      setError(err.response?.data?.error || 'Token lookup failed');
    }
  };
  useEffect(() => {
    if (!shopId) return;
    socket.emit('join:shop', shopId);
    axios.get(`${API_URL}/api/shops/${shopId}/queue`).then((res) => {
      setQueueData(res.data);
      setPhysicalCount(res.data.shop.physical_headcount_reported || 0);
      setRulesForm({
        service_hours: res.data.shop.service_hours || '08:00-13:00, 16:00-20:00',
        counter_count: res.data.shop.counter_count || 1,
        remote_arrival_deadline_mins: res.data.shop.remote_arrival_deadline_mins || 20,
        max_daily_tokens: res.data.shop.max_daily_tokens || 200
      });
    });
    loadReports();
    const savedRef = sessionStorage.getItem(storageKey);
    if (savedRef) {
      fetchTrackedToken(savedRef);
    }
    const handleLiveUpdate = (data) => {
      setQueueData(data);
      const activeRef = sessionStorage.getItem(storageKey);
      if (!activeRef) return;
      const match = [...data.serving, ...data.waiting].find(
        (t) => t.customer_ref === activeRef || t.token_number === activeRef
      );
      if (match) {
        setTrackedToken(match);
      } else {
        fetchTrackedToken(activeRef);
      }
    };
    socket.on('queue:updated', handleLiveUpdate);
    return () => socket.off('queue:updated', handleLiveUpdate);
  }, [shopId]);
  useEffect(() => {
    if (activeNav === 'reports' || activeNav === 'exceptions') {
      loadReports();
    }
  }, [activeNav]);
  const handleLookupSubmit = (e) => {
    e.preventDefault();
    fetchTrackedToken(lookupRef);
  };
  const clearLookup = () => {
    sessionStorage.removeItem(storageKey);
    setLookupRef('');
    setTrackedToken(null);
  };
  const handleWalkIn = async (e) => {
    e.preventDefault();
    setError('');
    setMsg('');
    try {
      const res = await axios.post(
        `${API_URL}/api/operator/shops/${shopId}/walkin`,
        { customerName: walkinName, customerRef: walkinRef },
        { headers }
      );
      setWalkinName('');
      setWalkinRef('');
      setMsg(`Walk-in token ${res.data.token.token_number} added.`);
    } catch (err) {
      setError(err.response?.data?.error || 'Failed to add walk-in');
    }
  };
  const handleCallNext = async () => {
    setError('');
    setMsg('');
    try {
      const res = await axios.post(`${API_URL}/api/operator/shops/${shopId}/call-next`, {}, { headers });
      if (res.data.called) {
        setMsg(`Now serving ${res.data.called.token_number}.`);
      }
    } catch (err) {
      setError(err.response?.data?.error || 'Cannot call next customer');
    }
  };
  const handleTokenAction = async (tokenId, action) => {
    setError('');
    setMsg('');
    await axios.patch(`${API_URL}/api/operator/shops/${shopId}/tokens/${tokenId}`, { action }, { headers });
    loadReports();
  };
  const updateReconciliationCount = async () => {
    setError('');
    setMsg('');
    await axios.patch(
      `${API_URL}/api/operator/shops/${shopId}/controls`,
      { physical_headcount_reported: Number(physicalCount) },
      { headers }
    );
    setMsg('Physical headcount updated.');
  };
  const togglePause = async (customReason = null) => {
    setError('');
    setMsg('');
    const nextPaused = queueData.shop.is_paused !== 1;
    await axios.patch(
      `${API_URL}/api/operator/shops/${shopId}/controls`,
      {
        is_paused: nextPaused,
        pause_reason: nextPaused ? (customReason || breakReason || 'Operator break') : null
      },
      { headers }
    );
    setMsg(nextPaused ? 'Service paused for break.' : 'Service resumed.');
  };
  const toggleRegistrations = async () => {
    setError('');
    setMsg('');
    const nextAccepting = queueData.shop.accepting_tokens !== 1;
    await axios.patch(
      `${API_URL}/api/operator/shops/${shopId}/controls`,
      { accepting_tokens: nextAccepting },
      { headers }
    );
    setMsg(nextAccepting ? 'New registrations resumed.' : 'New registrations paused.');
  };
  const saveException = async (e) => {
    e.preventDefault();
    setError('');
    setMsg('');
    try {
      const res = await axios.post(
        `${API_URL}/api/operator/shops/${shopId}/exceptions`,
        exceptionForm,
        { headers }
      );
      setExceptionForm({ token_ref: '', exception_type: 'NO_SHOW', note: '' });
      setMsg(
        res.data.token
          ? `Recorded ${exceptionForm.exception_type} for ${res.data.token}.`
          : 'Exceptional case logged.'
      );
      loadReports();
    } catch (err) {
      setError(err.response?.data?.error || 'Could not record exception.');
    }
  };
  const saveRules = async (e) => {
    e.preventDefault();
    setError('');
    setMsg('');
    try {
      await axios.patch(
        `${API_URL}/api/operator/shops/${shopId}/rules`,
        rulesForm,
        { headers }
      );
      setMsg('Service hours and queue rules saved.');
      loadReports();
    } catch (err) {
      setError(err.response?.data?.error || 'Could not save queue rules.');
    }
  };
  if (!queueData) {
    return <div className="polaris-main">Loading shop dashboard...</div>;
  }
  const acceptingRegistrations = Number(queueData.shop.accepting_tokens) === 1;
  const activeTokens = [...queueData.serving, ...queueData.waiting];
  const filteredWaiting = queueData.waiting.filter((tok) => {
    if (presenceFilter === 'PRESENT' && !tok.is_physically_present) return false;
    if (presenceFilter === 'REMOTE' && tok.is_physically_present) return false;
    const q = tableSearch.trim().toLowerCase();
    if (!q) return true;
    return (
      (tok.token_number || '').toLowerCase().includes(q) ||
      (tok.customer_name || '').toLowerCase().includes(q) ||
      (tok.customer_ref || '').toLowerCase().includes(q)
    );
  });
  return (
    <div className="polaris-shell">
      <aside className="polaris-sidebar">
        <div className="polaris-side-group">
          <button
            type="button"
            className={`polaris-nav-item ${activeNav === 'queue' ? 'is-active' : ''}`}
            onClick={() => openTab('queue')}
          >
            Waiting queue
          </button>
          <button
            type="button"
            className={`polaris-nav-item ${activeNav === 'lookup' ? 'is-active' : ''}`}
            onClick={() => openTab('lookup')}
          >
            Token lookup
          </button>
          <button
            type="button"
            className={`polaris-nav-item ${activeNav === 'walkin' ? 'is-active' : ''}`}
            onClick={() => openTab('walkin')}
          >
            Walk-in &amp; headcount
          </button>
          <button
            type="button"
            className={`polaris-nav-item ${activeNav === 'exceptions' ? 'is-active' : ''}`}
            onClick={() => openTab('exceptions')}
          >
            Breaks &amp; exceptions
          </button>
          <button
            type="button"
            className={`polaris-nav-item ${activeNav === 'rules' ? 'is-active' : ''}`}
            onClick={() => openTab('rules')}
          >
            Hours &amp; rules
          </button>
          <button
            type="button"
            className={`polaris-nav-item ${activeNav === 'reports' ? 'is-active' : ''}`}
            onClick={() => openTab('reports')}
          >
            Daily &amp; history
          </button>
          <button
            type="button"
            className={`polaris-nav-item ${activeNav === 'qr' ? 'is-active' : ''}`}
            onClick={() => openTab('qr')}
          >
            Shop QR code
          </button>
        </div>
        <div className="polaris-side-footer">
          <small>{queueData.shop.code}</small>
        </div>
      </aside>
      <main className="polaris-main">
        <div className="polaris-header">
          <h1>{PAGE_TITLES[activeNav]}</h1>
          <div className="polaris-header-actions">
            <button type="button" className="polaris-btn-secondary" onClick={toggleRegistrations}>
              {acceptingRegistrations ? 'Pause registrations' : 'Resume registrations'}
            </button>
            <button type="button" className="polaris-btn-secondary" onClick={() => togglePause()}>
              {queueData.shop.is_paused === 1 ? 'Resume service' : 'Start break'}
            </button>
            <button
              type="button"
              className="polaris-btn-primary"
              onClick={handleCallNext}
              disabled={queueData.serving.length > 0 || queueData.waiting.length === 0 || queueData.shop.is_paused === 1}
            >
              Call next
            </button>
          </div>
        </div>
        {msg && <div className="polaris-banner-ok">{msg}</div>}
        {error && <div className="polaris-banner-err">{error}</div>}
        {queueData.stats.reconciliationWarning && (
          <div className="polaris-banner-err">
            {queueData.stats.unrecordedPhysicalCount} person(s) waiting physically without a digital token.
          </div>
        )}
        {activeNav === 'queue' && (
          <>
            <div className="polaris-overview-grid">
              <div className="polaris-stats-2x2">
                <div className="polaris-card">
                  <span className="polaris-card-title">Now serving</span>
                  <strong className="polaris-card-metric">
                    {queueData.serving[0]?.token_number || '—'}
                  </strong>
                </div>
                <div className="polaris-card">
                  <span className="polaris-card-title">People waiting</span>
                  <strong className="polaris-card-metric">
                    {queueData.stats.totalWaiting} tokens
                  </strong>
                </div>
                <div className="polaris-card">
                  <span className="polaris-card-title">Registrations</span>
                  <strong className="polaris-card-metric">
                    {acceptingRegistrations ? 'Accepting' : 'Paused'}
                  </strong>
                </div>
                <div className="polaris-card">
                  <span className="polaris-card-title">Completed today</span>
                  <strong className="polaris-card-metric">
                    {queueData.stats.completedToday} served
                  </strong>
                </div>
              </div>
              <div className="polaris-card polaris-recent-card">
                <div className="polaris-recent-head">
                  <span className="polaris-card-title">Active counter</span>
                  <span className="polaris-muted">
                    {queueData.stats.serviceMetric
                      ? `Median ${queueData.stats.serviceMetric.medianMins}m | Avg ${queueData.stats.serviceMetric.averageMins}m | ${queueData.stats.serviceMetric.sampleCount} samples${queueData.stats.serviceMetric.usingDefault ? ' (default time)' : ''}`
                      : `${queueData.stats.avgServiceMins}m median`}
                  </span>
                </div>
                {queueData.serving.length > 0 ? (
                  queueData.serving.map((tok) => (
                    <div key={tok.id} style={{ marginBottom: '8px' }}>
                      <div className="polaris-link-row">
                        <strong>{tok.token_number} ({tok.customer_ref})</strong>
                        <span className="polaris-muted">Serving</span>
                      </div>
                      <div style={{ display: 'flex', gap: '6px', marginTop: '8px', flexWrap: 'wrap' }}>
                        <button
                          type="button"
                          className="polaris-btn-primary"
                          onClick={() => handleTokenAction(tok.id, 'COMPLETED')}
                        >
                          Complete
                        </button>
                        <button
                          type="button"
                          className="polaris-btn-secondary"
                          onClick={() => handleTokenAction(tok.id, 'NO_SHOW')}
                        >
                          Missed turn
                        </button>
                        <button
                          type="button"
                          className="polaris-btn-secondary"
                          onClick={() => handleTokenAction(tok.id, 'CANCELLED')}
                        >
                          Cancel
                        </button>
                      </div>
                    </div>
                  ))
                ) : (
                  <p className="polaris-muted">Counter is free. Click Call next to serve.</p>
                )}
                <button
                  type="button"
                  className="polaris-text-link"
                  onClick={() => openTab('exceptions')}
                >
                  Log break or exception
                </button>
              </div>
            </div>
            <div className="polaris-card polaris-table-card">
              <div className="polaris-toolbar">
                <div className="polaris-tabs">
                  {['ALL', 'PRESENT', 'REMOTE'].map((tab) => (
                    <button
                      key={tab}
                      type="button"
                      className={`polaris-tab ${presenceFilter === tab ? 'is-active' : ''}`}
                      onClick={() => setPresenceFilter(tab)}
                    >
                      {tab === 'ALL' ? 'All' : tab === 'PRESENT' ? 'Present' : 'En route'}
                    </button>
                  ))}
                </div>
                <input
                  type="search"
                  className="polaris-search"
                  placeholder="Filter by token, name, or ref..."
                  value={tableSearch}
                  onChange={(e) => setTableSearch(e.target.value)}
                />
              </div>
              <table className="polaris-table">
                <thead>
                  <tr>
                    <th>Token</th>
                    <th>Citizen / ref</th>
                    <th>Ahead / est.</th>
                    <th>Status</th>
                    <th>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredWaiting.map((tok) => (
                    <tr key={tok.id}>
                      <td><strong>{tok.token_number}</strong></td>
                      <td>{tok.customer_name} ({tok.customer_ref})</td>
                      <td>{tok.peopleAhead} ahead ({tok.estimatedWaitMins !== null ? `${tok.estimatedWaitMins}m` : 'Paused'})</td>
                      <td>{tok.turnAlert === 'APPROACHING' ? 'Approaching' : (tok.is_physically_present ? 'Present' : 'En route')}</td>
                      <td>
                        <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
                          {!tok.is_physically_present && (
                            <button
                              type="button"
                              className="polaris-btn-secondary"
                              style={{ padding: '4px 8px' }}
                              onClick={() => handleTokenAction(tok.id, 'ARRIVED')}
                            >
                              Arrived
                            </button>
                          )}
                          <button
                            type="button"
                            className="polaris-btn-secondary"
                            style={{ padding: '4px 8px' }}
                            onClick={() => handleTokenAction(tok.id, 'NO_SHOW')}
                          >
                            Missed turn
                          </button>
                          <button
                            type="button"
                            className="polaris-btn-secondary"
                            style={{ padding: '4px 8px' }}
                            onClick={() => handleTokenAction(tok.id, 'CANCELLED')}
                          >
                            Cancel
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
        {activeNav === 'lookup' && (
          <div className="polaris-card polaris-section-card">
            <form onSubmit={handleLookupSubmit} className="polaris-lookup-row">
              <input
                type="text"
                className="polaris-input-compact"
                placeholder="Reference or Token # (e.g., SLIP-101 or R-001)"
                value={lookupRef}
                onChange={(e) => setLookupRef(e.target.value)}
                required
              />
              <button type="submit" className="polaris-btn-primary">Track token</button>
              {trackedToken && (
                <button type="button" className="polaris-btn-secondary" onClick={clearLookup}>
                  Clear
                </button>
              )}
            </form>
            {activeTokens.length > 0 && (
              <div className="polaris-chip-row">
                {activeTokens.map((tok) => (
                  <button
                    key={tok.id}
                    type="button"
                    className={`polaris-chip ${tok.status === 'SERVING' ? 'is-serving' : ''}`}
                    onClick={() => {
                      setLookupRef(tok.token_number);
                      fetchTrackedToken(tok.token_number);
                    }}
                  >
                    {tok.token_number} ({tok.status === 'SERVING' ? 'Serving' : `${tok.peopleAhead} ahead`})
                  </button>
                ))}
              </div>
            )}
            {trackedToken && (
              <div className={`token-card ${trackedToken.status === 'SERVING' ? 'serving-highlight' : ''}`}>
                <strong>Token {trackedToken.token_number} ({trackedToken.customer_ref})</strong>
                <p>
                  Date: <strong>{formatDateDMY(trackedToken.queue_date || trackedToken.registered_at)}</strong> | Status: {trackedToken.status} | People Ahead: {trackedToken.peopleAhead} | Est. Wait: {trackedToken.estimatedWaitMins !== null ? `${trackedToken.estimatedWaitMins} mins` : 'Paused'}
                </p>
                {trackedToken.status === 'SERVING' && (
                  <div className="alert-info">Now being served at the counter.</div>
                )}
                {trackedToken.status === 'WAITING' && trackedToken.turnAlert === 'APPROACHING' && (
                  <div className="alert-warning">Turn approaching soon — ask citizen to stand near the counter.</div>
                )}
              </div>
            )}
          </div>
        )}
        {activeNav === 'walkin' && (
          <div className="admin-grid">
            <form onSubmit={handleWalkIn} className="polaris-card polaris-section-card">
              <h3>Register walk-in / assisted citizen</h3>
              <input
                type="text"
                placeholder="Citizen Name"
                value={walkinName}
                onChange={(e) => setWalkinName(e.target.value)}
              />
              <input
                type="text"
                placeholder="Slip / Ref # (Optional)"
                value={walkinRef}
                onChange={(e) => setWalkinRef(e.target.value)}
              />
              <button type="submit" className="polaris-btn-primary">Add walk-in token</button>
            </form>
            <div className="polaris-card polaris-section-card">
              <h3>Physical queue reconciliation</h3>
              <p className="polaris-muted">
                Digital present: {queueData.stats.physicallyPresentWaiting + queueData.serving.length} | Remote en route: {queueData.stats.remoteNotYetArrived}
              </p>
              <input
                type="number"
                min="0"
                value={physicalCount}
                onChange={(e) => setPhysicalCount(e.target.value)}
              />
              <button type="button" className="polaris-btn-secondary" onClick={updateReconciliationCount}>
                Update headcount
              </button>
            </div>
          </div>
        )}
        {activeNav === 'exceptions' && (
          <>
            <div className="admin-grid">
              <div className="polaris-card polaris-section-card">
                <h3>Break &amp; registration controls</h3>
                <p className="polaris-muted">
                  Service: {queueData.shop.is_paused === 1 ? `Paused (${queueData.shop.pause_reason || 'Break'})` : 'Active'} | Registrations: {acceptingRegistrations ? 'Open' : 'Paused'}
                </p>
                <input
                  type="text"
                  placeholder="Break reason (e.g., Lunch, weighing scale check)"
                  value={breakReason}
                  onChange={(e) => setBreakReason(e.target.value)}
                />
                <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', marginTop: '6px' }}>
                  <button type="button" className="polaris-btn-primary" onClick={() => togglePause(breakReason)}>
                    {queueData.shop.is_paused === 1 ? 'Resume service' : 'Pause for break'}
                  </button>
                  <button type="button" className="polaris-btn-secondary" onClick={toggleRegistrations}>
                    {acceptingRegistrations ? 'Pause registrations' : 'Resume registrations'}
                  </button>
                </div>
              </div>
              <form onSubmit={saveException} className="polaris-card polaris-section-card">
                <h3>Handle cancellation, missed turn, or exception</h3>
                <input
                  type="text"
                  placeholder="Token # or Ref (optional, e.g., R-001)"
                  value={exceptionForm.token_ref}
                  onChange={(e) => setExceptionForm({ ...exceptionForm, token_ref: e.target.value })}
                />
                <select
                  value={exceptionForm.exception_type}
                  onChange={(e) => setExceptionForm({ ...exceptionForm, exception_type: e.target.value })}
                >
                  <option value="NO_SHOW">Missed turn (No-show)</option>
                  <option value="CANCELLED">Cancellation</option>
                  <option value="REQUEUE">Re-queue citizen who returned</option>
                  <option value="EXCEPTIONAL_CASE">Exceptional case (senior / emergency)</option>
                </select>
                <input
                  type="text"
                  placeholder="Reason / note"
                  value={exceptionForm.note}
                  onChange={(e) => setExceptionForm({ ...exceptionForm, note: e.target.value })}
                  required
                />
                <button type="submit" className="polaris-btn-primary">Record exception</button>
              </form>
            </div>
            <div className="polaris-card polaris-table-card" style={{ marginTop: '14px' }}>
              <div className="polaris-toolbar">
                <strong>Recent exception &amp; rule events</strong>
              </div>
              <table className="polaris-table">
                <thead>
                  <tr>
                    <th>Time (IST)</th>
                    <th>Event</th>
                    <th>Details</th>
                  </tr>
                </thead>
                <tbody>
                  {(reports?.exceptions || []).map((ev) => (
                    <tr key={ev.id}>
                      <td>{formatDateDMY(ev.created_at, true)}</td>
                      <td><strong>{ev.action}</strong></td>
                      <td>{ev.details}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
        {activeNav === 'rules' && (
          <form onSubmit={saveRules} className="polaris-card polaris-section-card" style={{ maxWidth: '540px' }}>
            <h3>Service hours &amp; queue rules</h3>
            <label>Service hours</label>
            <input
              type="text"
              placeholder="e.g., 08:00-13:00, 16:00-20:00"
              value={rulesForm.service_hours}
              onChange={(e) => setRulesForm({ ...rulesForm, service_hours: e.target.value })}
              required
            />
            <label>Active counters</label>
            <input
              type="number"
              min="1"
              max="20"
              value={rulesForm.counter_count}
              onChange={(e) => setRulesForm({ ...rulesForm, counter_count: Number(e.target.value) })}
              required
            />
            <label>Remote arrival deadline (minutes)</label>
            <input
              type="number"
              min="5"
              max="180"
              value={rulesForm.remote_arrival_deadline_mins}
              onChange={(e) => setRulesForm({ ...rulesForm, remote_arrival_deadline_mins: Number(e.target.value) })}
              required
            />
            <label>Daily token cap</label>
            <input
              type="number"
              min="10"
              max="2000"
              value={rulesForm.max_daily_tokens}
              onChange={(e) => setRulesForm({ ...rulesForm, max_daily_tokens: Number(e.target.value) })}
              required
            />
            <button type="submit" className="polaris-btn-primary">Save rules</button>
          </form>
        )}
        {activeNav === 'reports' && (
          <>
            <div className="polaris-stats-2x2" style={{ marginBottom: '14px' }}>
              <div className="polaris-card">
                <span className="polaris-card-title">Issued today ({formatDateDMY(reports?.today)})</span>
                <strong className="polaris-card-metric">{reports?.dailySummary?.total || 0} tokens</strong>
              </div>
              <div className="polaris-card">
                <span className="polaris-card-title">Completed today</span>
                <strong className="polaris-card-metric">{reports?.dailySummary?.completed || 0} served</strong>
              </div>
              <div className="polaris-card">
                <span className="polaris-card-title">Cancelled / missed</span>
                <strong className="polaris-card-metric">
                  {(reports?.dailySummary?.cancelled || 0) + (reports?.dailySummary?.no_show || 0)} tokens
                </strong>
              </div>
              <div className="polaris-card">
                <span className="polaris-card-title">Walk-in vs remote</span>
                <strong className="polaris-card-metric">
                  {reports?.dailySummary?.walk_ins || 0} walk-in / {reports?.dailySummary?.remote || 0} remote
                </strong>
              </div>
            </div>
            <div className="polaris-card polaris-table-card">
              <div className="polaris-toolbar">
                <strong>Historical daily report (last 30 active days)</strong>
              </div>
              <table className="polaris-table">
                <thead>
                  <tr>
                    <th>Date</th>
                    <th>Total</th>
                    <th>Completed</th>
                    <th>Cancelled</th>
                    <th>Missed</th>
                    <th>Avg mins</th>
                  </tr>
                </thead>
                <tbody>
                  {(reports?.history || []).map((row) => (
                    <tr key={row.queue_date}>
                      <td><strong>{formatDateDMY(row.queue_date)}</strong></td>
                      <td>{row.total}</td>
                      <td>{row.completed || 0}</td>
                      <td>{row.cancelled || 0}</td>
                      <td>{row.no_show || 0}</td>
                      <td>{row.avg_mins ?? '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
        {activeNav === 'qr' && <ShopQrPanel shopId={shopId} shop={queueData.shop} token={auth.token} />}
      </main>
    </div>
  );
}
