import { create } from 'zustand';
import { apiJson, apiFetch } from '../lib/api';

/**
 * The traveller's long-term profile.
 *
 * Two kinds of data, and the distinction matters for the UI:
 *   - personal fields (name, country, age) the user owns and edits directly
 *   - inferred stats + narrative the agent derives from completed trips
 * The user can correct the first and reset the second, but never hand-edit
 * the stats — those must stay a faithful reflection of actual trip history.
 */
export const useProfileStore = create((set, get) => ({
  profile: null,
  loading: false,
  saving: false,
  error: null,

  loadProfile: async () => {
    set({ loading: true });
    try {
      const { profile } = await apiJson('/api/profile');
      set({ profile, loading: false });
    } catch (err) {
      set({ error: err.message, loading: false });
    }
  },

  savePersonal: async (fields) => {
    set({ saving: true, error: null });
    try {
      const { profile } = await apiJson('/api/profile', {
        method: 'PATCH',
        body: JSON.stringify(fields),
      });
      set({ profile, saving: false });
      return true;
    } catch (err) {
      set({ error: err.message, saving: false });
      return false;
    }
  },

  /** Forget inferred behaviour. Name, country and age survive. */
  resetLearned: async () => {
    set({ saving: true, error: null });
    try {
      const res = await apiFetch('/api/profile/learned', { method: 'DELETE' });
      const { profile } = await res.json();
      set({ profile, saving: false });
    } catch (err) {
      set({ error: err.message, saving: false });
    }
  },

  clearProfile: () => set({ profile: null, error: null }),
}));
