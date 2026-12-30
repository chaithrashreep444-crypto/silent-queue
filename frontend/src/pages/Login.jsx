import React, { useState } from 'react';
import axios from 'axios';

const API_URL = import.meta.env.VITE_API_URL || 'http://localhost:5000';

export default function Login({ onLoginSuccess, onBack }) {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');

  const handleSubmit = async (e) => {
    e.preventDefault();
    setError('');
    try {
      const res = await axios.post(`${API_URL}/api/auth/login`, { username, password });
      localStorage.setItem('sq_auth', JSON.stringify(res.data));
      onLoginSuccess(res.data);
    } catch (err) {
      setError(err.response?.data?.error || 'Login failed');
    }
  };

  return (
    <div className="container" style={{ maxWidth: '420px' }}>
      <button className="secondary-btn" onClick={onBack}>← Back to Public Queue</button>
      <h2>Staff & Admin Sign In</h2>
      {error && <p className="error-text">{error}</p>}
      <form onSubmit={handleSubmit} className="token-form">
        <input
          type="text"
          placeholder="Username (e.g., operator1 or admin)"
          value={username}
          onChange={(e) => setUsername(e.target.value)}
          required
        />
        <input
          type="password"
          placeholder="Password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          required
        />
        <button type="submit" className="primary-btn">Sign In</button>
      </form>
      <p className="small-note">
        Demo Operator: <code>operator1</code> / <code>Operator@1234</code><br />
        Demo Admin: <code>admin</code> / <code>Admin@1234</code>
      </p>
    </div>
  );
}
