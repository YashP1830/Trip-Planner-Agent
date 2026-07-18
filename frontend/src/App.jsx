import React, { useEffect, useState } from 'react';
import './App.css';
import { useAuthStore } from './store/useAuthStore';
import { useTripStore } from './store/useTripStore';
import AuthPage from './components/AuthPage';
import Dashboard from './components/Dashboard';
import Planner from './components/Planner';

/**
 * App shell and router.
 *
 * Three states: checking the session, signed out, signed in. Signed-in users
 * see either the dashboard or the planner — deliberately kept as local state
 * rather than a router dependency, since there are only two views.
 */
export default function App() {
  const { user, ready, bootstrap } = useAuthStore();
  const { openThread, resetStore } = useTripStore();
  const [view, setView] = useState('dashboard');

  // Ask the server whether a cookie session exists. Until this resolves we
  // render nothing meaningful, so signed-in users never see a login flash.
  useEffect(() => {
    bootstrap();
  }, [bootstrap]);

  // Landing on the dashboard after signing out should not keep the previous
  // view around.
  useEffect(() => {
    if (!user) setView('dashboard');
  }, [user]);

  if (!ready) {
    return (
      <div className="tp-boot">
        <div className="tp-spinner" />
        <p>Restoring your session…</p>
      </div>
    );
  }

  if (!user) return <AuthPage />;

  const handleNewTrip = () => {
    resetStore(); // blank slate: no leftover thread from a previous trip
    setView('planner');
  };

  const handleOpenTrip = async (threadId) => {
    setView('planner');
    await openThread(threadId);
  };

  if (view === 'planner') {
    return <Planner onBack={() => setView('dashboard')} />;
  }

  return <Dashboard onNewTrip={handleNewTrip} onOpenTrip={handleOpenTrip} />;
}
