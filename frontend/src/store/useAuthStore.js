import { create } from 'zustand';
import { apiJson, ApiError } from '../lib/api';

export const useAuthStore = create((set, get) => ({
  user: null,
  // `ready` guards the very first render: until we've asked the server whether
  // a cookie session exists, we can't tell "logged out" from "not checked yet",
  // and rendering the login screen too early flashes it at signed-in users.
  ready: false,
  submitting: false,
  error: null,

  bootstrap: async () => {
    try {
      const { user } = await apiJson('/api/auth/me', {}, { retry: false });
      set({ user, ready: true });
    } catch {
      set({ user: null, ready: true });
    }
  },

  register: async ({ email, password, name }) => {
    set({ submitting: true, error: null });
    try {
      const { user } = await apiJson('/api/auth/register', {
        method: 'POST',
        body: JSON.stringify({ email, password, name }),
      }, { retry: false });
      set({ user, submitting: false });
      return true;
    } catch (err) {
      set({
        error: err instanceof ApiError ? err.message : 'Could not create your account.',
        submitting: false,
      });
      return false;
    }
  },

  login: async ({ email, password }) => {
    set({ submitting: true, error: null });
    try {
      const { user } = await apiJson('/api/auth/login', {
        method: 'POST',
        body: JSON.stringify({ email, password }),
      }, { retry: false });
      set({ user, submitting: false });
      return true;
    } catch (err) {
      set({
        error: err instanceof ApiError ? err.message : 'Could not sign you in.',
        submitting: false,
      });
      return false;
    }
  },

  logout: async () => {
    try {
      await apiJson('/api/auth/logout', { method: 'POST' }, { retry: false });
    } catch {
      /* clear locally regardless */
    }
    set({ user: null, error: null });
  },

  clearError: () => set({ error: null }),
}));
