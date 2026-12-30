import React, { useState, useEffect } from 'react';
import axios from 'axios';
import { io } from 'socket.io-client';
import { translations } from '../i18n/translations';
const API_URL = import.meta.env.VITE_API_URL || 'http://localhost:5000';
const socket = io(API_URL);
export default function CustomerView({ lang, setLang }) {
  const t = translations[lang];
  const [shops, setShops] = useState([]);
  const [activeNav, setActiveNav] = useState('token');
  const [statusFilter, setStatusFilter] = useState('ALL');
  const [tableSearch, setTableSearch] = useState('');
  const [selectedShopId, setSelectedShopId] = useState('');
  const [queueData, setQueueData] = useState(null);
  const [customerRef, setCustomerRef] = useState('');
  const [customerName, setCustomerName] = useState('');
  const [myToken, setMyToken] = useState(null);
  const [error, setError] = useState('');
  useEffect(() => {
    axios.get(`${API_URL}/api/shops`).then((res) => {
      setShops(res.data);
      const path = window.location.pathname.match(/\/shop\/([^/]+)\/?$/);
      let ref = new URLSearchParams(window.location.search).get('shopId');
      if (path) {
        try { ref = decodeURIComponent(path[1]); } catch { ref = path[1]; }
      }
      const linked = ref && res.data.find(
        (s) => s.id === ref || s.code.toUpperCase() === ref.toUpperCase()
      );
      if (linked) {
        setSelectedShopId(linked.id);
      } else if (path) {
        setError('This shop link is not recognised. Choose your centre from the list.');
      } else if (res.data.length > 0) {
        setSelectedShopId(res.data[0].id);
      }
    }).catch(() => setError('Cannot connect to backend server on port 5000.'));
  }, []);
  useEffect(() => {
    if (!selectedShopId) return;
    socket.emit('join:shop', selectedShopId);
    axios.get(`${API_URL}/api/shops/${selectedShopId}/queue`).then((res) => setQueueData(res.data));
    const savedRef = localStorage.getItem(`sq_ref_${selectedShopId}`);
    
    if (savedRef) {
      setCustomerRef(savedRef);
          axios.get(`${API_URL}/api/shops/${selectedShopId}/queue`).then((res) => setQueueData(res.data));

    const params = new URLSearchParams(window.location.search);
    if (params.get('new') === '1') {
      localStorage.removeItem(`sq_ref_${selectedShopId}`);
      params.delete('new');
      const nextQuery = params.toString();
      window.history.replaceState({}, '', `${window.location.pathname}${nextQuery ? `?${nextQuery}` : ''}`);
    }

    const savedRef = localStorage.getItem(`sq_ref_${selectedShopId}`);

      axios.get(`${API_URL}/api/shops/${selectedShopId}/tokens/lookup/${savedRef}`)
        .then((res) => setMyToken(res.data))
        .catch(() => setMyToken(null));
    } else {
      setMyToken(null);
    }
    const handleUpdate = (updatedMetrics) => {
      setQueueData(updatedMetrics);
      setMyToken((prev) => {
        if (!prev) return null;
        const activeMatch = [...updatedMetrics.serving, ...updatedMetrics.waiting].find((item) => item.id === prev.id);
        if (activeMatch) return activeMatch;
        axios.get(`${API_URL}/api/shops/${selectedShopId}/tokens/lookup/${prev.customer_ref}`)
          .then((r) => setMyToken(r.data))
          .catch(() => {});
        return prev;
      });
    };
    socket.on('queue:updated', handleUpdate);
    return () => socket.off('queue:updated', handleUpdate);
  }, [selectedShopId]);
  const handleRequestToken = async (e) => {
    e.preventDefault();
    setError('');
    try {
      const res = await axios.post(`${API_URL}/api/shops/${selectedShopId}/tokens/remote`, {
        customerRef,
        customerName
      });
      localStorage.setItem(`sq_ref_${selectedShopId}`, res.data.token.customer_ref);
      setMyToken(res.data.token);
    } catch (err) {
      setError(err.response?.data?.error || 'Unable to generate token');
    }
  };
  const handleUseAnotherSlip = () => {
  if (selectedShopId) {
    localStorage.removeItem(`sq_ref_${selectedShopId}`);
  }
  setMyToken(null);
  setCustomerRef('');
  setCustomerName('');
  setError('');
};

  const peopleAheadOfMe = myToken && queueData
    ? queueData.waiting.findIndex((item) => item.id === myToken.id)
    : -1;
  const myEstimate = queueData?.waiting.find((item) => item.id === myToken?.id)?.estimatedWaitMins;
  const metric = queueData?.stats.serviceMetric;
  const remoteDisabled = Number(queueData?.shop?.allow_remote_registration) === 0;
  const isShopOpen = (s) => Number(s.is_open) === 1 || s.is_open === true;
  const filteredShops = shops.filter((s) => {
    const open = isShopOpen(s);
    if (statusFilter === 'OPEN' && !open) return false;
    if (statusFilter === 'CLOSED' && open) return false;
    const q = tableSearch.trim().toLowerCase();
    if (!q) return true;
    return (
      (s.code || '').toLowerCase().includes(q) ||
      (s.name || '').toLowerCase().includes(q) ||
      (s.category || '').toLowerCase().includes(q)
    );
  });
  return (
    <div className="polaris-shell">
      <aside className="polaris-sidebar">
        <div className="polaris-side-group">
          <button
            type="button"
            className={`polaris-nav-item ${activeNav === 'token' ? 'is-active' : ''}`}
            onClick={() => setActiveNav('token')}
          >
            Virtual token
          </button>
          <button
            type="button"
            className={`polaris-nav-item ${activeNav === 'centres' ? 'is-active' : ''}`}
            onClick={() => setActiveNav('centres')}
          >
            All centres
          </button>
        </div>
        <div className="polaris-side-footer">
          <small>{t.subtitle}</small>
        </div>
      </aside>
      <main className="polaris-main">
        <div className="polaris-header">
          <h1>{t.appTitle}</h1>
          <div className="polaris-header-actions">
            <select
              className="polaris-mini-select"
              value={selectedShopId}
              onChange={(e) => { setSelectedShopId(e.target.value); setError(''); }}
            >
              {!selectedShopId && <option value="">Select a centre</option>}
              {shops.map((s) => (
                <option key={s.id} value={s.id}>
                  {lang === 'kn' && s.name_kn ? s.name_kn : s.name} ({s.code})
                </option>
              ))}
            </select>
            <button
              type="button"
              className="polaris-btn-primary"
              onClick={() => setLang(lang === 'en' ? 'kn' : 'en')}
            >
              {lang === 'en' ? 'ಕನ್ನಡ' : 'English'}
            </button>
          </div>
        </div>
        <div className="polaris-banner-ok">{t.disclaimer}</div>
        {error && <div className="polaris-banner-err">{error}</div>}
        {queueData?.shop?.is_paused === 1 && (
          <div className="polaris-banner-err">
            {t.pausedBanner} {queueData.shop.pause_reason || 'Short break'}
          </div>
        )}
        <div className="polaris-overview-grid">
          <div className="polaris-stats-2x2">
            <div className="polaris-card">
              <span className="polaris-card-title">{t.currentlyServing}</span>
              <strong className="polaris-card-metric">
                {queueData?.serving[0]?.token_number || '—'}
              </strong>
            </div>
            <div className="polaris-card">
              <span className="polaris-card-title">{t.peopleAhead}</span>
              <strong className="polaris-card-metric">
                {queueData ? queueData.stats.totalWaiting : 0}
              </strong>
            </div>
            <div className="polaris-card">
              <span className="polaris-card-title">{t.estWait}</span>
              <strong className="polaris-card-metric">
                {queueData && queueData.stats.estimatedWaitMins !== null
                  ? `${queueData.stats.estimatedWaitMins} ${t.mins}`
                  : 'Paused'}
              </strong>
              {metric && (
                <small className="polaris-muted">
                  Median {metric.medianMins} {t.mins} per person (avg {metric.averageMins}, {metric.sampleCount} samples{metric.usingDefault ? ', default time' : ''})
                </small>
              )}
            </div>
            <div className="polaris-card">
              <span className="polaris-card-title">Centre status</span>
              <strong className="polaris-card-metric">
                {queueData?.shop?.is_open ? 'Open' : 'Closed'}
              </strong>
            </div>
          </div>
          <div className="polaris-card polaris-recent-card">
            <span className="polaris-card-title">{t.yourToken}</span>
            {myToken && ['WAITING', 'SERVING'].includes(myToken.status) ? (
              <div>
                <strong className="polaris-card-metric">{myToken.token_number}</strong>
                <p className="polaris-muted">
                  {myToken.status === 'SERVING' ? t.statusServing : t.statusWaiting}
                </p>
                {myToken.status === 'WAITING' && peopleAheadOfMe >= 0 && (
                  <p className="polaris-muted">Ahead: {peopleAheadOfMe}</p>
                )}
              </div>
            ) : (
              <p className="polaris-muted">{t.estimateNote}</p>
            )}
            <button
              type="button"
              className="polaris-text-link"
              onClick={() => setActiveNav('centres')}
            >
              Browse centres
            </button>
          </div>
        </div>
        {activeNav === 'token' && (
          myToken && ['WAITING', 'SERVING'].includes(myToken.status) ? (
            <div className={`polaris-card ${myToken.status === 'SERVING' ? 'serving-highlight' : ''}`}>
              <h3>{t.yourToken}: {myToken.token_number}</h3>
              <p><strong>Status:</strong> {myToken.status === 'SERVING' ? t.statusServing : t.statusWaiting}</p>
              {myToken.status === 'WAITING' && peopleAheadOfMe >= 0 && (
                <p><strong>People Ahead of You:</strong> {peopleAheadOfMe}</p>
              )}
              {myToken.status === 'WAITING' && myEstimate != null && (
                <p><strong>{t.estWait}:</strong> {myEstimate} {t.mins}</p>
              )}
              {myToken.source === 'REMOTE' && !myToken.is_physically_present && (
                <p className="polaris-muted">{t.arrivalWarning}</p>
              )}
              <button
              type="button"
              className="polaris-btn-secondary"
              style={{ marginTop: '10px' }}
              onClick={handleUseAnotherSlip}
            >
              Enter another slip number
            </button>
            </div>
          ) : remoteDisabled ? (
            <div className="polaris-card polaris-section-card">
              <h3>{lang === 'kn' ? 'ಅಂಗಡಿಯಲ್ಲಿ ಚೆಕ್-ಇನ್ ಅಗತ್ಯ' : 'On-site check-in required'}</h3>
              <p>
                {lang === 'kn'
                  ? 'ಮನೆಯಿಂದ ನೋಂದಣಿ ಸ್ಥಗಿತಗೊಂಡಿದೆ. ಅಂಗಡಿಗೆ ಬಂದು ಕೌಂಟರ್‌ನಲ್ಲಿ ಟೋಕನ್ ಪಡೆಯಿರಿ.'
                  : 'Joining from home is turned off. Visit the centre and check in at the counter to get your token.'}
              </p>
            </div>
          ) : (
            <form onSubmit={handleRequestToken} className="polaris-card polaris-section-card">
              <h3>{t.getToken}</h3>
              <input
                type="text"
                placeholder={t.refLabel}
                value={customerRef}
                onChange={(e) => setCustomerRef(e.target.value)}
                required
              />
              <input
                type="text"
                placeholder={t.nameLabel}
                value={customerName}
                onChange={(e) => setCustomerName(e.target.value)}
              />
              <button
                type="submit"
                className="polaris-btn-primary"
                disabled={!queueData?.shop?.accepting_tokens}
              >
                {t.getToken}
              </button>
            </form>
          )
        )}
        {activeNav === 'centres' && (
          <div className="polaris-card polaris-table-card">
            <div className="polaris-toolbar">
              <div className="polaris-tabs">
                {['ALL', 'OPEN', 'CLOSED'].map((tab) => (
                  <button
                    key={tab}
                    type="button"
                    className={`polaris-tab ${statusFilter === tab ? 'is-active' : ''}`}
                    onClick={() => setStatusFilter(tab)}
                  >
                    {tab === 'ALL' ? 'All' : tab === 'OPEN' ? 'Open' : 'Closed'}
                  </button>
                ))}
              </div>
              <input
                type="search"
                className="polaris-search"
                placeholder="Filter by code or name..."
                value={tableSearch}
                onChange={(e) => setTableSearch(e.target.value)}
              />
            </div>
            <table className="polaris-table">
              <thead>
                <tr>
                  <th>Code</th>
                  <th>Centre name</th>
                  <th>Category</th>
                  <th>Status</th>
                  <th>Action</th>
                </tr>
              </thead>
              <tbody>
                {filteredShops.map((s) => (
                  <tr key={s.id}>
                    <td><strong>{s.code}</strong></td>
                    <td>{lang === 'kn' && s.name_kn ? s.name_kn : s.name}</td>
                    <td>{s.category}</td>
                    <td>{isShopOpen(s) ? 'Open' : 'Closed'}</td>
                    <td>
                      <button
                        type="button"
                        className="polaris-btn-secondary"
                        style={{ padding: '4px 8px' }}
                        onClick={() => {
                          setSelectedShopId(s.id);
                          setActiveNav('token');
                        }}
                      >
                        Select
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </main>
    </div>
  );
}
