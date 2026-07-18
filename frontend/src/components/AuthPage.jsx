import React, { useState } from 'react';
import { useAuthStore } from '../store/useAuthStore';

export default function AuthPage() {
  const { login, register, submitting, error, clearError } = useAuthStore();
  const [mode, setMode] = useState('login');
  const [form, setForm] = useState({ email: '', password: '', name: '' });

  const isRegister = mode === 'register';

  const switchMode = () => {
    clearError();
    setMode(isRegister ? 'login' : 'register');
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (isRegister) await register(form);
    else await login({ email: form.email, password: form.password });
  };

  const set = (key) => (e) => setForm({ ...form, [key]: e.target.value });

  return (
    <div className="tp-auth-root">
      <div className="tp-auth-card fade-in">
        <div className="tp-auth-brand">
          <p className="tp-eyebrow">Agentic Workflow Application</p>
          <h1>Trip Blueprint Engine</h1>
          <p className="tp-subheading">
            {isRegister
              ? 'Create an account to save and revisit every trip you plan.'
              : 'Sign in to pick up where your last expedition left off.'}
          </p>
        </div>

        {error && (
          <div className="tp-error tp-auth-error">
            <span>{error}</span>
          </div>
        )}

        <form onSubmit={handleSubmit} className="tp-form-layout">
          {isRegister && (
            <div className="tp-field">
              <label htmlFor="name">Display name</label>
              <input
                id="name"
                className="tp-input"
                type="text"
                autoComplete="name"
                placeholder="What should we call you?"
                value={form.name}
                onChange={set('name')}
              />
            </div>
          )}

          <div className="tp-field">
            <label htmlFor="email">Email</label>
            <input
              id="email"
              className="tp-input"
              type="email"
              autoComplete="email"
              placeholder="you@example.com"
              value={form.email}
              onChange={set('email')}
              required
            />
          </div>

          <div className="tp-field">
            <label htmlFor="password">Password</label>
            <input
              id="password"
              className="tp-input"
              type="password"
              autoComplete={isRegister ? 'new-password' : 'current-password'}
              placeholder={isRegister ? 'At least 8 characters' : '••••••••'}
              value={form.password}
              onChange={set('password')}
              required
              minLength={isRegister ? 8 : undefined}
            />
          </div>

          <button type="submit" className="tp-btn tp-btn-primary" disabled={submitting}>
            {submitting
              ? 'Working…'
              : isRegister
                ? 'Create account'
                : 'Sign in'}
          </button>
        </form>

        <p className="tp-auth-switch">
          {isRegister ? 'Already have an account?' : "Don't have an account?"}{' '}
          <button type="button" onClick={switchMode}>
            {isRegister ? 'Sign in' : 'Create one'}
          </button>
        </p>
      </div>
    </div>
  );
}
