import React, { useEffect, useState } from 'react';
import './App.css';
import { useAuthStore } from './store/useAuthStore';
import { useTripStore } from './store/useTripStore';
import { useProfileStore } from './store/useProfileStore';
import { useThemeStore } from './store/useThemeStore';
import AuthPage from './components/AuthPage';
import Dashboard from './components/Dashboard';
import Planner from './components/Planner';
import ProfilePage from './components/ProfilePage';
import TopNav from './components/TopNav';
import TabBar from './components/TabBar';

/**
 * Shell and router.
 *
 * Views: trips (dashboard) · planner · profile. Kept as local state rather
 * than pulling in a router — there are three destinations and no deep links.
 */
export default function App() {
  const { user, ready, bootstrap, logout } = useAuthStore();
  const { openThread, resetStore, clearSessionData } = useTripStore();
  const { clearProfile } = useProfileStore();
  const initTheme = useThemeStore((s) => s.init);
  const [view, setView] = useState('trips');

  // Theme first so the correct palette is applied before anything renders.
  useEffect(() => {
    initTheme();
  }, [initTheme]);

  // Ask the server whether a cookie session exists. Until it answers we can't
  // distinguish "signed out" from "not checked yet", and rendering the login
  // screen too early flashes it at signed-in users.
  useEffect(() => {
    bootstrap();
  }, [bootstrap]);

  useEffect(() => {
    if (!user) setView('trips');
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

  const handleSignOut = async () => {
    await logout();
    // Neither the previous user's trips nor their travel profile should be
    // visible to whoever signs in next on this machine.
    clearSessionData();
    clearProfile();
  };

  const handleNewTrip = () => {
    resetStore(); // blank slate — no leftover thread from a previous trip
    setView('planner');
  };

  const handleOpenTrip = async (threadId) => {
    setView('planner');
    await openThread(threadId);
  };

  const handleNavigate = (next) => {
    if (next === 'trips') resetStore();
    setView(next);
  };

  return (
    <>
      <TopNav view={view} onNavigate={handleNavigate} onSignOut={handleSignOut} />
      {view === 'planner' && <Planner onBack={() => handleNavigate('trips')} />}
      {view === 'profile' && <ProfilePage />}
      {view === 'trips' && (
        <Dashboard onNewTrip={handleNewTrip} onOpenTrip={handleOpenTrip} />
      )}
      <TabBar view={view} onNavigate={handleNavigate} onNewTrip={handleNewTrip} />
    </>
  );
}
