import React, { useState } from 'react';
import { useAuthStore } from '../store/useAuthStore';
import { useThemeStore } from '../store/useThemeStore';
import Logo from './Logo';

export default function AuthPage() {
  const { login, register, submitting, error, clearError } = useAuthStore();
  const { theme, toggle } = useThemeStore();
  const [mode, setMode] = useState('signin');
  const [form, setForm] = useState({ email: '', password: '', name: '' });

  const isSignUp = mode === 'signup';
  const set = (key) => (e) => setForm({ ...form, [key]: e.target.value });

  const switchTo = (next) => {
    clearError();
    setMode(next);
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (isSignUp) await register(form);
    else await login({ email: form.email, password: form.password });
  };

  return (
    <div className="tp-auth-root">
      <div className="tp-auth-card fade-in">
        <Logo size={28} />

        <div className="tp-auth-hero">
          <div className="tp-auth-title">
            {isSignUp ? 'Create your account' : 'Welcome back'}
          </div>
          <div className="tp-auth-tagline">
            {isSignUp
              ? 'Start planning trips the agent remembers'
              : 'Sign in to keep planning your trips'}
          </div>
        </div>

        <div className="tp-tabs" role="tablist">
          <button
            role="tab"
            aria-selected={!isSignUp}
            className={`tp-tab ${!isSignUp ? 'is-active' : ''}`}
            onClick={() => switchTo('signin')}
          >
            Sign in
          </button>
          <button
            role="tab"
            aria-selected={isSignUp}
            className={`tp-tab ${isSignUp ? 'is-active' : ''}`}
            onClick={() => switchTo('signup')}
          >
            Sign up
          </button>
        </div>

        {error && <div className="tp-alert">{error}</div>}

        <form className="tp-auth-form" onSubmit={handleSubmit}>
          {isSignUp && (
            <div className="tp-field">
              <label htmlFor="name">Name</label>
              <input
                id="name"
                className="tp-input"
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
              autoComplete={isSignUp ? 'new-password' : 'current-password'}
              placeholder={isSignUp ? 'At least 8 characters' : '••••••••'}
              value={form.password}
              onChange={set('password')}
              required
              minLength={isSignUp ? 8 : undefined}
            />
          </div>

          <button type="submit" className="tp-btn tp-btn-primary" disabled={submitting}>
            {submitting ? 'Working…' : 'Continue →'}
          </button>
        </form>

        <div className="tp-auth-foot">
          {isSignUp ? 'Already have an account? ' : "Don't have an account? "}
          <button
            className="tp-link-btn"
            onClick={() => switchTo(isSignUp ? 'signin' : 'signup')}
          >
            {isSignUp ? 'Sign in' : 'Sign up'}
          </button>
          {' · '}
          <button className="tp-link-btn" onClick={toggle}>
            {theme === 'dark' ? 'Light mode' : 'Dark mode'}
          </button>
        </div>
      </div>
    </div>
  );
}
