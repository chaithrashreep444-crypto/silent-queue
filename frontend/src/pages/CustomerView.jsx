import React, { useState, useEffect } from 'react';
import axios from 'axios';
import { io } from 'socket.io-client';
import { translations } from '../i18n/translations';

const API_URL = (import.meta.env.VITE_API_URL || 'http://localhost:5000').replace(/\/+$/, '');
const socket = io(API_URL);

export default function CustomerView({ lang = 'en', setLang }) {
  const t = translations?.[lang] || translations?.en || {};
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
    axios
      .get(`${API_URL}/api/shops`)
      .then((res) => {
        const list = Array.isArray(res.data) ? res.data : [];
        setShops(list);
        const params = new URLSearchParams(window.location.search);
        const qrShop = params.get('shopId');
        if (qrShop && list.some((s) => s.id === qrShop)) {
          setSelectedShopId(qrShop);
        } else if (list.length > 0) {
          setSelectedShopId(list[0].id);
        }
      })
      .catch(() => setError('Cannot connect to backend server.'));
  }, []);

  useEffect(() => {
    if (!selectedShopId) return;
    socket.emit('join:shop', selectedShopId);

    axios
      .get(`${API_URL}/api/shops/${selectedShopId}/queue`)
      .then((res) => setQueueData(res.data))
      .catch(() => {});

    const params = new URLSearchParams(window.location.search);
    if (params.get('new') === '1') {
      localStorage.removeItem(`sq_ref_${selectedShopId}`);
      params.delete('new');
      const nextQuery = params.toString();
      window.history.replaceState(
        {},
        '',
        `${window.location.pathname}${nextQuery ? `?${nextQuery}` : ''}`
      );
      setMyToken(null);
      setCustomerRef('');
      setCustomerName('');
    } else {
      const savedRef = localStorage.getItem(`sq_ref_${selectedShopId}`);
      if (savedRef) {
        setCustomerRef(savedRef);
        axios
          .get(`${API_URL}/api/shops/${selectedShopId}/tokens/lookup/${encodeURIComponent(savedRef)}`)
          .then((res) => setMyToken(res.data))
          .catch(() => setMyToken(null));
      } else {
        setMyToken(null);
      }
    }

    const handleUpdate = (updatedMetrics) => {
      if (!updatedMetrics) return;
      setQueueData(updatedMetrics);
      setMyToken((prev) => {
        if (!prev) return null;
        const servingList = Array.isArray(updatedMetrics.serving) ? updatedMetrics.serving : [];
        const waitingList = Array.isArray(updatedMetrics.waiting) ? updatedMetrics.waiting : [];
        const activeMatch = [...servingList, ...waitingList].find((item) => item.id === prev.id);
        return activeMatch || prev;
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
      if (res.data?.token?.customer_ref) {
        localStorage.setItem(`sq_ref_${selectedShopId}`, res.data.token.customer_ref);
      }
      setMyToken(res.data?.token || null);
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

  const servingList = Array.isArray(queueData?.serving) ? queueData.serving : [];
  const waitingList = Array.isArray(queueData?.waiting) ? queueData.waiting : [];
  const peopleAheadOfMe = myToken ? waitingList.findIndex((item) => item.id === myToken.id) : -1;
  const isShopOpen = (s) => Number(s?.is_open) === 1 || s?.is_open === true;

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

  const hasActiveToken = myToken && ['WAITING', 'SERVING'].includes(myToken.status);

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
          <small>{t.subtitle || 'Virtual queue'}</small>
        </div>
      </aside>

      <main className="polaris-main">
        <div className="polaris-header">
          <h1>{t.appTitle || 'Silent Queue'}</h1>
          <div className="polaris-header-actions">
            <select
              className="polaris-mini-select"
              value={selectedShopId}
              onChange={(e) => setSelectedShopId(e.target.value)}
            >
              {shops.map((s) => (
                <option key={s.id} value={s.id}>
                  {lang === 'kn' && s.name_kn ? s.name_kn : s.name} ({s.code})
                </option>
              ))}
            </select>
            {typeof setLang === 'function' && (
              <button
                type="button"
                className="polaris-btn-primary"
                onClick={() => setLang(lang === 'en' ? 'kn' : 'en')}
              >
                {lang === 'en' ? 'ಕನ್ನಡ' : 'English'}
              </button>
            )}
          </div>
        </div>

        {t.disclaimer && <div className="polaris-banner-ok">{t.disclaimer}</div>}
        {error && <div className="polaris-banner-err">{error}</div>}
        {Number(queueData?.shop?.is_paused) === 1 && (
          <div className="polaris-banner-err">
            {t.pausedBanner || 'Queue paused:'} {queueData?.shop?.pause_reason || 'Short break'}
          </div>
        )}

        <div className="polaris-overview-grid">
          <div className="polaris-stats-2x2">
            <div className="polaris-card">
              <span className="polaris-card-title">{t.currentlyServing || 'Now serving'}</span>
              <strong className="polaris-card-metric">
                {servingList[0]?.token_number || '—'}
              </strong>
            </div>
            <div className="polaris-card">
              <span className="polaris-card-title">{t.peopleAhead || 'People waiting'}</span>
              <strong className="polaris-card-metric">
                {queueData?.stats?.totalWaiting ?? 0}
              </strong>
            </div>
            <div className="polaris-card">
              <span className="polaris-card-title">{t.estWait || 'Estimated wait'}</span>
              <strong className="polaris-card-metric">
                {queueData?.stats?.estimatedWaitMins !== null && queueData?.stats?.estimatedWaitMins !== undefined
                  ? `${queueData.stats.estimatedWaitMins} ${t.mins || 'mins'}`
                  : 'Paused'}
              </strong>
            </div>
            <div className="polaris-card">
              <span className="polaris-card-title">Centre status</span>
              <strong className="polaris-card-metric">
                {Number(queueData?.shop?.is_open) === 1 ? 'Open' : 'Closed'}
              </strong>
            </div>
          </div>

          <div className="polaris-card polaris-recent-card">
            <span className="polaris-card-title">{t.yourToken || 'Your token'}</span>
            {hasActiveToken ? (
              <div>
                <strong className="polaris-card-metric">{myToken.token_number}</strong>
                <p className="polaris-muted">
                  {myToken.status === 'SERVING'
                    ? (t.statusServing || 'Your turn now')
                    : (t.statusWaiting || 'Waiting')}
                </p>
                {myToken.status === 'WAITING' && peopleAheadOfMe >= 0 && (
                  <p className="polaris-muted">Ahead: {peopleAheadOfMe}</p>
                )}
              </div>
            ) : (
              <p className="polaris-muted">{t.estimateNote || 'Enter your slip number below to join the queue.'}</p>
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
          hasActiveToken ? (
            <div className={`polaris-card ${myToken.status === 'SERVING' ? 'serving-highlight' : ''}`}>
              <h3>{t.yourToken || 'Your token'}: {myToken.token_number}</h3>
              <p>
                <strong>Status:</strong>{' '}
                {myToken.status === 'SERVING'
                  ? (t.statusServing || 'Your turn now')
                  : (t.statusWaiting || 'Waiting')}
              </p>
              {myToken.status === 'WAITING' && peopleAheadOfMe >= 0 && (
                <p><strong>People Ahead of You:</strong> {peopleAheadOfMe}</p>
              )}
              {myToken.source === 'REMOTE' && !myToken.is_physically_present && t.arrivalWarning && (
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
          ) : (
            <form onSubmit={handleRequestToken} className="polaris-card polaris-section-card">
              <h3>{t.getToken || 'Request virtual token'}</h3>
              <input
                type="text"
                placeholder={t.refLabel || 'Household Slip / Reference ID'}
                value={customerRef}
                onChange={(e) => setCustomerRef(e.target.value)}
                required
              />
              <input
                type="text"
                placeholder={t.nameLabel || 'Name (optional)'}
                value={customerName}
                onChange={(e) => setCustomerName(e.target.value)}
              />
              <button
                type="submit"
                className="polaris-btn-primary"
                disabled={queueData?.shop ? Number(queueData.shop.accepting_tokens) !== 1 : false}
              >
                {t.getToken || 'Request virtual token'}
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
