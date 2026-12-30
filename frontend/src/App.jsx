import React, { useState } from 'react';
import CustomerView from './pages/CustomerView';
import OperatorDashboard from './pages/OperatorDashboard';
import AdminDashboard from './pages/AdminDashboard';
import Login from './pages/Login';
import './App.css';
export default function App() {
  const [lang, setLang] = useState('en');
  const [auth, setAuth] = useState(() => {
    const saved = localStorage.getItem('sq_auth');
    return saved ? JSON.parse(saved) : null;
  });
  const [showLogin, setShowLogin] = useState(false);
  const isShopLink = window.location.pathname.startsWith('/shop/');
  const handleLogout = () => {
    localStorage.removeItem('sq_auth');
    setAuth(null);
    setShowLogin(false);
  };
  return (
    <div>
      <nav className="navbar">
        <span className="brand">Silent Queue</span>
        <div>
          {auth ? (
            <>
              <span style={{ marginRight: '12px' }}>{auth.user.name} ({auth.user.role})</span>
              <button className="secondary-btn" onClick={handleLogout}>Logout</button>
            </>
          ) : (
            <button className="secondary-btn" onClick={() => setShowLogin(!showLogin)}>
              {showLogin ? 'Customer View' : 'Staff / Admin Login'}
            </button>
          )}
        </div>
      </nav>
      {auth && !isShopLink ? (
        auth.user.role === 'ADMIN' ? <AdminDashboard auth={auth} /> : <OperatorDashboard auth={auth} />
      ) : showLogin ? (
        <Login onLoginSuccess={(data) => { setAuth(data); setShowLogin(false); }} onBack={() => setShowLogin(false)} />
      ) : (
        <CustomerView lang={lang} setLang={setLang} />
      )}
    </div>
  );
}
