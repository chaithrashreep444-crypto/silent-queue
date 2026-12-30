import React, { useState, useEffect } from 'react';
import axios from 'axios';
import { io } from 'socket.io-client';

const API_URL = import.meta.env.VITE_API_URL || 'http://localhost:5000';
const socket = io(API_URL);

const CATEGORY_PREFIXES = {
  RATION_SHOP: 'FPS',
  HOSPITAL: 'HOSP',
  RTO: 'RTO',
  BANK: 'BANK',
  COLLEGE: 'COL'
};

const PAGE_TITLES = {
  centres: 'Service centres',
  monitor: 'Live queue monitor',
  create: 'Add centre & staff',
  staff: 'Staff accounts',
  logs: 'Audit logs'
};

function buildCategoryCodeRegex(category) {
  const prefix = CATEGORY_PREFIXES[category];
  if (!prefix) return null;
  return new RegExp(`^${prefix}-[A-Z0-9]{2,6}-[0-9]{2,4}$`);
}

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

export default function AdminDashboard({ auth }) {
  const [data, setData] = useState({ shops: [], users: [], logs: [] });
  const [activeNav, setActiveNav] = useState('centres');
  const [statusFilter, setStatusFilter] = useState('ALL');
  const [tableSearch, setTableSearch] = useState('');
  const [selectedShopId, setSelectedShopId] = useState(() => sessionStorage.getItem('sq_admin_shop') || '');
  const [liveQueue, setLiveQueue] = useState(null);
  const [lookupRef, setLookupRef] = useState(() => sessionStorage.getItem('sq_admin_lookup') || '');
  const [trackedToken, setTrackedToken] = useState(null);
  const [lookupError, setLookupError] = useState('');
  const [editingShop, setEditingShop] = useState(null);
  const [editingUser, setEditingUser] = useState(null);
  const [shopForm, setShopForm] = useState({
    code: '',
    name: '',
    name_kn: '',
    address: '',
    category: 'RATION_SHOP'
  });
  const [userForm, setUserForm] = useState({
    username: '',
    password: '',
    full_name: '',
    role: 'OPERATOR',
    assigned_shop_id: ''
  });
  const [msg, setMsg] = useState('');
  const [shopError, setShopError] = useState('');

  const headers = { Authorization: `Bearer ${auth.token}` };

  const openTab = (tabName) => {
    setActiveNav(tabName);
    window.scrollTo({ top: 0, behavior: 'auto' });
  };

  const loadData = () => {
    axios.get(`${API_URL}/api/admin/overview`, { headers }).then((res) => {
      setData(res.data);
      const hasValidSelection = res.data.shops.some((s) => s.id === selectedShopId);
      if (!hasValidSelection) {
        const nextId = res.data.shops[0]?.id || '';
        if (nextId) {
          sessionStorage.setItem('sq_admin_shop', nextId);
        } else {
          sessionStorage.removeItem('sq_admin_shop');
          setLiveQueue(null);
        }
        setSelectedShopId(nextId);
      }
    });
  };

  const fetchTrackedToken = async (targetShopId, refValue) => {
    const clean = refValue.trim().toUpperCase();
    if (!targetShopId || !clean) return;
    try {
      const res = await axios.get(
        `${API_URL}/api/staff/shops/${targetShopId}/tokens/lookup/${encodeURIComponent(clean)}`,
        { headers }
      );
      sessionStorage.setItem('sq_admin_lookup', clean);
      setTrackedToken(res.data.token);
      setLookupError('');
    } catch (err) {
      setTrackedToken(null);
      setLookupError(err.response?.data?.error || 'Token not found');
    }
  };

  useEffect(() => {
    loadData();
  }, []);

  useEffect(() => {
    if (!selectedShopId) return;
    sessionStorage.setItem('sq_admin_shop', selectedShopId);
    socket.emit('join:shop', selectedShopId);

    axios.get(`${API_URL}/api/shops/${selectedShopId}/queue`).then((res) => {
      setLiveQueue(res.data);
    });

    const savedRef = sessionStorage.getItem('sq_admin_lookup');
    if (savedRef) {
      fetchTrackedToken(selectedShopId, savedRef);
    }

    const onUpdate = (updated) => {
      setLiveQueue(updated);
      const activeRef = sessionStorage.getItem('sq_admin_lookup');
      if (!activeRef) return;
      const match = [...updated.serving, ...updated.waiting].find(
        (t) => t.customer_ref === activeRef || t.token_number === activeRef
      );
      if (match) {
        setTrackedToken(match);
      } else {
        fetchTrackedToken(selectedShopId, activeRef);
      }
    };

    socket.on('queue:updated', onUpdate);
    return () => socket.off('queue:updated', onUpdate);
  }, [selectedShopId]);

  const handleLookup = (e) => {
    e.preventDefault();
    fetchTrackedToken(selectedShopId, lookupRef);
  };

  const createShop = async (e) => {
    e.preventDefault();
    setMsg('');
    setShopError('');

    const selectedCategory = shopForm.category;
    const prefix = CATEGORY_PREFIXES[selectedCategory];
    const formatRegex = buildCategoryCodeRegex(selectedCategory);
    const cleanCode = shopForm.code.trim().toUpperCase();

    if (!formatRegex || !formatRegex.test(cleanCode)) {
      setShopError(
        `Invalid code format for ${selectedCategory}. Use ${prefix}-BRANCH-NUMBER (e.g., ${prefix}-RMG-02).`
      );
      return;
    }

    const isDuplicate = data.shops.some(
      (s) => (s.code || '').trim().toUpperCase() === cleanCode
    );
    if (isDuplicate) {
      setShopError(
        `Shop code ${cleanCode} already exists. Please enter a unique code.`
      );
      return;
    }

    try {
      await axios.post(
        `${API_URL}/api/admin/shops`,
        { ...shopForm, code: cleanCode, category: selectedCategory },
        { headers }
      );
      setShopForm({ code: '', name: '', name_kn: '', address: '', category: selectedCategory });
      setMsg(`New service centre added (${cleanCode}).`);
      loadData();
    } catch (err) {
      setShopError(err.response?.data?.error || 'Could not add service centre.');
    }
  };

  const startEditShop = (shop) => {
    setMsg('');
    setShopError('');
    setEditingShop({
      id: shop.id,
      code: shop.code || '',
      name: shop.name || '',
      name_kn: shop.name_kn || '',
      address: shop.address || '',
      category: shop.category || 'RATION_SHOP'
    });
    openTab('centres');
  };

  const saveEditShop = async (e) => {
    e.preventDefault();
    if (!editingShop) return;
    setMsg('');
    setShopError('');

    const selectedCategory = editingShop.category;
    const prefix = CATEGORY_PREFIXES[selectedCategory];
    const formatRegex = buildCategoryCodeRegex(selectedCategory);
    const cleanCode = editingShop.code.trim().toUpperCase();
    const cleanName = editingShop.name.trim();

    if (!formatRegex || !formatRegex.test(cleanCode)) {
      setShopError(
        `Invalid code format for ${selectedCategory}. Use ${prefix}-BRANCH-NUMBER (e.g., ${prefix}-RMG-02).`
      );
      return;
    }

    if (!cleanName) {
      setShopError('Centre name cannot be empty.');
      return;
    }

    const isDuplicate = data.shops.some(
      (s) => s.id !== editingShop.id && (s.code || '').trim().toUpperCase() === cleanCode
    );
    if (isDuplicate) {
      setShopError(
        `Shop code ${cleanCode} already exists. Please enter a unique code.`
      );
      return;
    }

    try {
      await axios.patch(
        `${API_URL}/api/admin/shops/${editingShop.id}`,
        {
          code: cleanCode,
          name: cleanName,
          name_kn: editingShop.name_kn.trim() || cleanName,
          address: editingShop.address.trim(),
          category: selectedCategory
        },
        { headers }
      );
      setEditingShop(null);
      setMsg(`Updated service centre ${cleanCode} (${cleanName}).`);
      loadData();
    } catch (err) {
      setShopError(err.response?.data?.error || 'Could not update service centre.');
    }
  };

  const deleteShop = async (shop) => {
    const confirmed = window.confirm(
      `Delete ${shop.code} (${shop.name}) and its queue records?`
    );
    if (!confirmed) return;

    setMsg('');
    setShopError('');
    try {
      await axios.delete(`${API_URL}/api/admin/shops/${shop.id}`, { headers });
      if (editingShop?.id === shop.id) {
        setEditingShop(null);
      }
      setMsg(`Deleted service centre ${shop.code}.`);
      loadData();
    } catch (err) {
      setShopError(err.response?.data?.error || `Could not delete ${shop.code}.`);
    }
  };

  const createUser = async (e) => {
    e.preventDefault();
    setMsg('');
    setShopError('');
    try {
      await axios.post(`${API_URL}/api/admin/users`, userForm, { headers });
      setUserForm({ username: '', password: '', full_name: '', role: 'OPERATOR', assigned_shop_id: '' });
      setMsg('Staff account created.');
      loadData();
    } catch (err) {
      setShopError(err.response?.data?.error || 'Could not create staff account.');
    }
  };

  const startEditUser = (staff) => {
    setMsg('');
    setShopError('');
    setEditingUser({
      id: staff.id,
      full_name: staff.full_name || '',
      username: staff.username || '',
      role: staff.role || 'OPERATOR',
      assigned_shop_id: staff.assigned_shop_id || '',
      password: ''
    });
    openTab('staff');
  };

  const saveEditUser = async (e) => {
    e.preventDefault();
    if (!editingUser) return;
    setMsg('');
    setShopError('');

    const cleanUsername = editingUser.username.trim();
    const cleanFullName = editingUser.full_name.trim();
    if (!cleanUsername || !cleanFullName) {
      setShopError('Full name and username are required.');
      return;
    }

    const isDuplicate = data.users.some(
      (u) => u.id !== editingUser.id && (u.username || '').toLowerCase() === cleanUsername.toLowerCase()
    );
    if (isDuplicate) {
      setShopError(`Username ${cleanUsername} already exists.`);
      return;
    }

    try {
      await axios.patch(
        `${API_URL}/api/admin/users/${editingUser.id}`,
        {
          full_name: cleanFullName,
          username: cleanUsername,
          role: editingUser.role,
          assigned_shop_id: editingUser.role === 'ADMIN' ? null : editingUser.assigned_shop_id,
          password: editingUser.password
        },
        { headers }
      );
      setEditingUser(null);
      setMsg(`Updated staff account ${cleanUsername}.`);
      loadData();
    } catch (err) {
      setShopError(err.response?.data?.error || 'Could not update staff account.');
    }
  };

  const deleteUser = async (staff) => {
    const confirmed = window.confirm(`Delete staff account ${staff.username} (${staff.full_name})?`);
    if (!confirmed) return;

    setMsg('');
    setShopError('');
    try {
      await axios.delete(`${API_URL}/api/admin/users/${staff.id}`, { headers });
      if (editingUser?.id === staff.id) {
        setEditingUser(null);
      }
      setMsg(`Deleted staff account ${staff.username}.`);
      loadData();
    } catch (err) {
      setShopError(err.response?.data?.error || `Could not delete ${staff.username}.`);
    }
  };

  const changeShopStatus = async (shop, nextValue) => {
    const nextOpen = nextValue === 'OPEN';
    setMsg('');
    setShopError('');
    try {
      await axios.patch(
        `${API_URL}/api/operator/shops/${shop.id}/controls`,
        { is_open: nextOpen, accepting_tokens: nextOpen },
        { headers }
      );
      setData((prev) => ({
        ...prev,
        shops: prev.shops.map((item) =>
          item.id === shop.id
            ? { ...item, is_open: nextOpen ? 1 : 0, accepting_tokens: nextOpen ? 1 : 0 }
            : item
        )
      }));
      setMsg(`${shop.code} is now ${nextOpen ? 'Open' : 'Closed'}.`);
      loadData();
    } catch (err) {
      setShopError(err.response?.data?.error || `Failed to update ${shop.code}.`);
    }
  };

  const handleCallNextAdmin = async () => {
    if (!selectedShopId) return;
    setMsg('');
    setShopError('');
    try {
      const res = await axios.post(
        `${API_URL}/api/operator/shops/${selectedShopId}/call-next`,
        {},
        { headers }
      );
      if (res.data.called) {
        setMsg(`Now serving ${res.data.called.token_number}.`);
      } else {
        setMsg('No waiting tokens in this centre right now.');
      }
      loadData();
    } catch (err) {
      setShopError(err.response?.data?.error || 'Could not call the next token.');
    }
  };

  const handleServingActionAdmin = async (tokenId, tokenNumber, action) => {
    if (!selectedShopId) return;
    setMsg('');
    setShopError('');
    try {
      await axios.patch(
        `${API_URL}/api/operator/shops/${selectedShopId}/tokens/${tokenId}`,
        { action },
        { headers }
      );
      setMsg(
        action === 'COMPLETED'
          ? `${tokenNumber} marked completed (ration coupon collected).`
          : `${tokenNumber} moved out of the line (${action}).`
      );
      loadData();
    } catch (err) {
      setShopError(err.response?.data?.error || `Could not update ${tokenNumber}.`);
    }
  };

  const isShopOpen = (s) => Number(s.is_open) === 1 || s.is_open === true;
  const openCount = data.shops.filter(isShopOpen).length;
  const closedCount = data.shops.length - openCount;

  const filteredShops = data.shops.filter((s) => {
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

  const activeTokens = liveQueue ? [...liveQueue.serving, ...liveQueue.waiting] : [];
  const expectedPrefix = CATEGORY_PREFIXES[shopForm.category];

  return (
    <div className="polaris-shell">
      <aside className="polaris-sidebar">
        <div className="polaris-side-group">
          <button
            type="button"
            className={`polaris-nav-item ${activeNav === 'centres' ? 'is-active' : ''}`}
            onClick={() => openTab('centres')}
          >
            Service centres
          </button>
          <button
            type="button"
            className={`polaris-nav-item ${activeNav === 'monitor' ? 'is-active' : ''}`}
            onClick={() => openTab('monitor')}
          >
            Live queue monitor
          </button>
          <button
            type="button"
            className={`polaris-nav-item ${activeNav === 'create' ? 'is-active' : ''}`}
            onClick={() => openTab('create')}
          >
            Add centre &amp; staff
          </button>
          <button
            type="button"
            className={`polaris-nav-item ${activeNav === 'staff' ? 'is-active' : ''}`}
            onClick={() => openTab('staff')}
          >
            Staff accounts
          </button>
          <button
            type="button"
            className={`polaris-nav-item ${activeNav === 'logs' ? 'is-active' : ''}`}
            onClick={() => openTab('logs')}
          >
            Audit logs
          </button>
        </div>
        <div className="polaris-side-footer">
          <small>{auth.user.name}</small>
        </div>
      </aside>

      <main className="polaris-main">
        <div className="polaris-header">
          <h1>{PAGE_TITLES[activeNav]}</h1>
          <div className="polaris-header-actions">
            <button
              type="button"
              className="polaris-btn-secondary"
              onClick={() => openTab('monitor')}
            >
              Inspect queue
            </button>
            <button
              type="button"
              className="polaris-btn-primary"
              onClick={() => openTab('create')}
            >
              Add centre
            </button>
          </div>
        </div>

        {msg && <div className="polaris-banner-ok">{msg}</div>}
        {shopError && <div className="polaris-banner-err">{shopError}</div>}

        {activeNav === 'centres' && (
          <>
            {editingShop && (
              <form onSubmit={saveEditShop} className="polaris-card polaris-section-card">
                <h3>Edit service centre</h3>
                <select
                  value={editingShop.category}
                  onChange={(e) => {
                    setShopError('');
                    setEditingShop({ ...editingShop, category: e.target.value });
                  }}
                >
                  <option value="RATION_SHOP">Ration Shop (FPS)</option>
                  <option value="HOSPITAL">Hospital / Clinic (HOSP)</option>
                  <option value="RTO">RTO Office (RTO)</option>
                  <option value="BANK">Bank Branch (BANK)</option>
                  <option value="COLLEGE">College Admin Office (COL)</option>
                </select>
                <input
                  placeholder={`Code (e.g., ${CATEGORY_PREFIXES[editingShop.category]}-RMG-02)`}
                  value={editingShop.code}
                  onChange={(e) => {
                    setShopError('');
                    setEditingShop({ ...editingShop, code: e.target.value });
                  }}
                  required
                />
                <input
                  placeholder="Centre Name (English)"
                  value={editingShop.name}
                  onChange={(e) => setEditingShop({ ...editingShop, name: e.target.value })}
                  required
                />
                <input
                  placeholder="Centre Name (Kannada)"
                  value={editingShop.name_kn}
                  onChange={(e) => setEditingShop({ ...editingShop, name_kn: e.target.value })}
                />
                <input
                  placeholder="Address"
                  value={editingShop.address}
                  onChange={(e) => setEditingShop({ ...editingShop, address: e.target.value })}
                  required
                />
                <div style={{ display: 'flex', gap: '8px', marginTop: '6px' }}>
                  <button type="submit" className="polaris-btn-primary">Save changes</button>
                  <button
                    type="button"
                    className="polaris-btn-secondary"
                    onClick={() => {
                      setShopError('');
                      setEditingShop(null);
                    }}
                  >
                    Cancel
                  </button>
                </div>
              </form>
            )}

            <div className="polaris-overview-grid">
              <div className="polaris-stats-2x2">
                <div className="polaris-card">
                  <span className="polaris-card-title">Open centres</span>
                  <strong className="polaris-card-metric">{openCount} centres</strong>
                </div>

                <div className="polaris-card">
                  <span className="polaris-card-title">Now serving</span>
                  <strong className="polaris-card-metric">
                    {liveQueue?.serving[0]?.token_number || '—'}
                  </strong>
                  <div style={{ display: 'flex', gap: '6px', marginTop: '10px', flexWrap: 'wrap' }}>
                    {liveQueue?.serving?.length > 0 ? (
                      <>
                        <button
                          type="button"
                          className="polaris-btn-primary"
                          onClick={() =>
                            handleServingActionAdmin(
                              liveQueue.serving[0].id,
                              liveQueue.serving[0].token_number,
                              'COMPLETED'
                            )
                          }
                        >
                          Coupon collected
                        </button>
                        <button
                          type="button"
                          className="polaris-btn-secondary"
                          onClick={() =>
                            handleServingActionAdmin(
                              liveQueue.serving[0].id,
                              liveQueue.serving[0].token_number,
                              'NO_SHOW'
                            )
                          }
                        >
                          Out of line
                        </button>
                      </>
                    ) : (
                      <button
                        type="button"
                        className="polaris-btn-primary"
                        disabled={!liveQueue || liveQueue.waiting.length === 0 || liveQueue.shop?.is_paused === 1}
                        onClick={handleCallNextAdmin}
                      >
                        Call next
                      </button>
                    )}
                  </div>
                </div>

                <div className="polaris-card">
                  <span className="polaris-card-title">Waiting in queue</span>
                  <strong className="polaris-card-metric">
                    {liveQueue ? `${liveQueue.stats.totalWaiting} tokens` : '0 tokens'}
                  </strong>
                </div>

                <div className="polaris-card">
                  <span className="polaris-card-title">Closed centres</span>
                  <strong className="polaris-card-metric">{closedCount} centres</strong>
                </div>
              </div>

              <div className="polaris-card polaris-recent-card">
                <div className="polaris-recent-head">
                  <span className="polaris-card-title">Recent tokens</span>
                  <select
                    className="polaris-mini-select"
                    value={selectedShopId}
                    onChange={(e) => setSelectedShopId(e.target.value)}
                  >
                    {data.shops.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.code}
                      </option>
                    ))}
                  </select>
                </div>
                {activeTokens.length === 0 ? (
                  <p className="polaris-muted">No active tokens right now.</p>
                ) : (
                  <ul className="polaris-recent-list">
                    {activeTokens.slice(0, 4).map((tok) => (
                      <li key={tok.id}>
                        <button
                          type="button"
                          className="polaris-link-row"
                          onClick={() => {
                            openTab('monitor');
                            setLookupRef(tok.token_number);
                            fetchTrackedToken(selectedShopId, tok.token_number);
                          }}
                        >
                          <span>{tok.token_number} ({tok.customer_ref})</span>
                          <span className="polaris-muted">
                            {tok.status === 'SERVING' ? 'Serving' : `${tok.peopleAhead} ahead`}
                          </span>
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
                <button
                  type="button"
                  className="polaris-text-link"
                  onClick={() => openTab('monitor')}
                >
                  View all entries
                </button>
              </div>
            </div>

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
                    <th>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredShops.map((s) => (
                    <tr key={s.id}>
                      <td><strong>{s.code}</strong></td>
                      <td>{s.name}</td>
                      <td>{s.category}</td>
                      <td>
                        <select
                          className="polaris-mini-select"
                          value={isShopOpen(s) ? 'OPEN' : 'CLOSED'}
                          onChange={(e) => changeShopStatus(s, e.target.value)}
                        >
                          <option value="OPEN">Open</option>
                          <option value="CLOSED">Closed</option>
                        </select>
                      </td>
                      <td>
                        <div style={{ display: 'flex', gap: '6px' }}>
                          <button
                            type="button"
                            className="polaris-btn-secondary"
                            style={{ padding: '4px 8px' }}
                            onClick={() => startEditShop(s)}
                          >
                            Edit
                          </button>
                          <button
                            type="button"
                            className="polaris-btn-secondary"
                            style={{ padding: '4px 8px', color: '#8e1f0b', borderColor: '#f7c3c0' }}
                            onClick={() => deleteShop(s)}
                          >
                            Delete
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

        {activeNav === 'monitor' && (
          <div className="polaris-card polaris-section-card">
            <div className="polaris-toolbar">
              <strong>Live Queue Monitor &amp; Token Lookup</strong>
              <select
                className="polaris-input-compact"
                value={selectedShopId}
                onChange={(e) => setSelectedShopId(e.target.value)}
              >
                {data.shops.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name} ({s.code})
                  </option>
                ))}
              </select>
            </div>

            <form onSubmit={handleLookup} className="polaris-lookup-row">
              <input
                type="text"
                className="polaris-input-compact"
                placeholder="Lookup Reference or Token # (e.g., SLIP-101 or R-001)"
                value={lookupRef}
                onChange={(e) => setLookupRef(e.target.value)}
                required
              />
              <button type="submit" className="polaris-btn-primary">
                Retrieve token
              </button>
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
                      fetchTrackedToken(selectedShopId, tok.token_number);
                    }}
                  >
                    {tok.token_number} ({tok.status === 'SERVING' ? 'Serving' : `${tok.peopleAhead} ahead`})
                  </button>
                ))}
              </div>
            )}

            {lookupError && <p className="error-text">{lookupError}</p>}
            {trackedToken && (
              <div className={`token-card ${trackedToken.status === 'SERVING' ? 'serving-highlight' : ''}`}>
                <strong>Token {trackedToken.token_number} ({trackedToken.customer_ref})</strong>
                <p>
                  Date: <strong>{formatDateDMY(trackedToken.queue_date || trackedToken.registered_at)}</strong> | Status: {trackedToken.status} | People Ahead: {trackedToken.peopleAhead} | Est. Wait: {trackedToken.estimatedWaitMins !== null ? `${trackedToken.estimatedWaitMins} mins` : 'Paused'}
                </p>
                {trackedToken.status === 'SERVING' && (
                  <div className="alert-info">Token is currently being served.</div>
                )}
                {trackedToken.status === 'WAITING' && trackedToken.turnAlert === 'APPROACHING' && (
                  <div className="alert-warning">Token turn is approaching (2 or fewer ahead).</div>
                )}
              </div>
            )}
          </div>
        )}

        {activeNav === 'create' && (
          <div className="admin-grid">
            <form onSubmit={createShop} className="polaris-card polaris-section-card">
              <h3>Add Service Centre / Shop</h3>
              <select
                value={shopForm.category}
                onChange={(e) => {
                  setShopError('');
                  setShopForm({ ...shopForm, category: e.target.value });
                }}
              >
                <option value="RATION_SHOP">Ration Shop (FPS)</option>
                <option value="HOSPITAL">Hospital / Clinic (HOSP)</option>
                <option value="RTO">RTO Office (RTO)</option>
                <option value="BANK">Bank Branch (BANK)</option>
                <option value="COLLEGE">College Admin Office (COL)</option>
              </select>
              <input
                placeholder={`Code (e.g., ${expectedPrefix}-RMG-02)`}
                value={shopForm.code}
                onChange={(e) => {
                  setShopError('');
                  setShopForm({ ...shopForm, code: e.target.value });
                }}
                required
              />
              <input
                placeholder="Centre Name (English)"
                value={shopForm.name}
                onChange={(e) => setShopForm({ ...shopForm, name: e.target.value })}
                required
              />
              <input
                placeholder="Centre Name (Kannada)"
                value={shopForm.name_kn}
                onChange={(e) => setShopForm({ ...shopForm, name_kn: e.target.value })}
              />
              <input
                placeholder="Address"
                value={shopForm.address}
                onChange={(e) => setShopForm({ ...shopForm, address: e.target.value })}
                required
              />
              <button type="submit" className="polaris-btn-primary">Create centre</button>
            </form>

            <form onSubmit={createUser} className="polaris-card polaris-section-card">
              <h3>Create Staff Account</h3>
              <input placeholder="Full Name" value={userForm.full_name} onChange={(e) => setUserForm({ ...userForm, full_name: e.target.value })} required />
              <input placeholder="Username" value={userForm.username} onChange={(e) => setUserForm({ ...userForm, username: e.target.value })} required />
              <input type="password" placeholder="Initial Password" value={userForm.password} onChange={(e) => setUserForm({ ...userForm, password: e.target.value })} required />
              <select value={userForm.assigned_shop_id} onChange={(e) => setUserForm({ ...userForm, assigned_shop_id: e.target.value })} required>
                <option value="">-- Assign to Centre --</option>
                {data.shops.map((s) => (
                  <option key={s.id} value={s.id}>{s.name} ({s.code})</option>
                ))}
              </select>
              <button type="submit" className="polaris-btn-primary">Create operator</button>
            </form>
          </div>
        )}

        {activeNav === 'staff' && (
          <>
            {editingUser && (
              <form onSubmit={saveEditUser} className="polaris-card polaris-section-card">
                <h3>Edit staff account</h3>
                <input
                  placeholder="Full Name"
                  value={editingUser.full_name}
                  onChange={(e) => setEditingUser({ ...editingUser, full_name: e.target.value })}
                  required
                />
                <input
                  placeholder="Username"
                  value={editingUser.username}
                  onChange={(e) => setEditingUser({ ...editingUser, username: e.target.value })}
                  required
                />
                <select
                  value={editingUser.role}
                  onChange={(e) => setEditingUser({ ...editingUser, role: e.target.value })}
                >
                  <option value="OPERATOR">Operator</option>
                  <option value="ADMIN">Admin</option>
                </select>
                {editingUser.role === 'OPERATOR' && (
                  <select
                    value={editingUser.assigned_shop_id}
                    onChange={(e) => setEditingUser({ ...editingUser, assigned_shop_id: e.target.value })}
                    required
                  >
                    <option value="">-- Assign to Centre --</option>
                    {data.shops.map((s) => (
                      <option key={s.id} value={s.id}>{s.name} ({s.code})</option>
                    ))}
                  </select>
                )}
                <input
                  type="password"
                  placeholder="New Password (leave blank to keep current)"
                  value={editingUser.password}
                  onChange={(e) => setEditingUser({ ...editingUser, password: e.target.value })}
                />
                <div style={{ display: 'flex', gap: '8px', marginTop: '6px' }}>
                  <button type="submit" className="polaris-btn-primary">Save staff changes</button>
                  <button
                    type="button"
                    className="polaris-btn-secondary"
                    onClick={() => {
                      setShopError('');
                      setEditingUser(null);
                    }}
                  >
                    Cancel
                  </button>
                </div>
              </form>
            )}

            <div className="polaris-card polaris-table-card">
              <div className="polaris-toolbar">
                <strong>Staff accounts ({data.users.length})</strong>
                <button
                  type="button"
                  className="polaris-btn-primary"
                  onClick={() => openTab('create')}
                >
                  Add staff
                </button>
              </div>
              <table className="polaris-table">
                <thead>
                  <tr>
                    <th>Username</th>
                    <th>Full name</th>
                    <th>Role</th>
                    <th>Assigned centre</th>
                    <th>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {data.users.map((u) => {
                    const assignedShop = data.shops.find((s) => s.id === u.assigned_shop_id);
                    return (
                      <tr key={u.id}>
                        <td><strong>{u.username}</strong></td>
                        <td>{u.full_name}</td>
                        <td>{u.role}</td>
                        <td>{assignedShop ? `${assignedShop.code} (${assignedShop.name})` : 'All centres'}</td>
                        <td>
                          <div style={{ display: 'flex', gap: '6px' }}>
                            <button
                              type="button"
                              className="polaris-btn-secondary"
                              style={{ padding: '4px 8px' }}
                              onClick={() => startEditUser(u)}
                            >
                              Edit
                            </button>
                            {u.id !== auth.user.id && (
                              <button
                                type="button"
                                className="polaris-btn-secondary"
                                style={{ padding: '4px 8px', color: '#8e1f0b', borderColor: '#f7c3c0' }}
                                onClick={() => deleteUser(u)}
                              >
                                Delete
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </>
        )}

        {activeNav === 'logs' && (
          <div className="polaris-card polaris-table-card">
            <table className="polaris-table">
              <thead>
                <tr>
                  <th>Time (IST)</th>
                  <th>Action</th>
                  <th>Details</th>
                </tr>
              </thead>
              <tbody>
                {data.logs.map((l) => (
                  <tr key={l.id}>
                    <td>{formatDateDMY(l.created_at, true)}</td>
                    <td><strong>{l.action}</strong></td>
                    <td>{l.details}</td>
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
