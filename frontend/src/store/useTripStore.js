import { create } from 'zustand';
import { apiJson, apiStream, apiFetch } from '../lib/api';

// ---------------------------------------------------------------------------
// All requests go to the Express gateway, which authenticates the session and
// forwards to Python with the caller's user id attached. Threads are owned by
// users server-side, so these endpoints only ever return the current user's.
//
//   POST   /api/trip/start     { thread_id, place, num_people, days } -> SSE
//   POST   /api/trip/continue  { thread_id, user_input }              -> SSE
//   GET    /api/threads                     -> { threads: [...] }
//   GET    /api/threads/:id                 -> { state, pending_interrupt }
//   DELETE /api/threads/:id
//
// SSE events: node | token | interrupt | error | state
// ---------------------------------------------------------------------------

const LAST_THREAD_KEY = 'tp:lastThreadId';

// The stages in the order the graph runs them. Used to keep the progress/label
// moving strictly FORWARD during a run: when a paused section resumes, its
// *_choose node re-emits a `node` event for the step you just finished, which
// would otherwise snap the loading label back to (e.g.) "choosing transport"
// while the next section is actually being generated. We ignore any node event
// that sits at or behind the stage we've already advanced to.
const STAGE_ORDER = [
  'router', 'hitl_terrain_prompt', 'hitl_region_prompt', 'feasibility_check',
  'hitl_budget_prompt', 'researching', 'hitl_transport_prompt',
  'hitl_accommodation_prompt', 'hitl_food_prompt', 'hitl_activities_prompt',
  'synthesizing', 'completed',
];
const stageIndex = (id) => STAGE_ORDER.indexOf(id);

function makeThreadId() {
  return typeof crypto !== 'undefined' && crypto.randomUUID
    ? crypto.randomUUID()
    : `thread-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

async function consumeStream(response, handlers) {
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });

    const chunks = buffer.split('\n\n');
    buffer = chunks.pop(); // keep the trailing partial frame

    for (const chunk of chunks) {
      if (!chunk.trim()) continue;
      const lines = chunk.split('\n');
      const eventLine = lines.find((l) => l.startsWith('event:'));
      // A single SSE frame may carry multiple data: lines — join them all
      // rather than only reading the first, which truncated long payloads.
      const dataLines = lines.filter((l) => l.startsWith('data:'));
      if (!dataLines.length) continue;

      const eventName = eventLine ? eventLine.replace('event:', '').trim() : 'message';
      const raw = dataLines.map((l) => l.replace(/^data:\s?/, '')).join('\n');

      const parse = (fallback) => {
        try {
          return JSON.parse(raw);
        } catch {
          return fallback;
        }
      };

      if (eventName === 'node') handlers.onNode?.(parse({}).id);
      else if (eventName === 'token') handlers.onToken?.(parse(raw));
      else if (eventName === 'interrupt') handlers.onInterrupt?.(parse(null));
      else if (eventName === 'error') handlers.onError?.(parse({}).message || 'Graph error');
      else if (eventName === 'state') handlers.onState?.(parse(null));
    }
  }
}

export const useTripStore = create((set, get) => ({
  graphState: null,
  loading: false,        // true only during the initial request handshake
  isStreaming: false,    // true while the graph is actively running
  error: null,

  threadId: null,
  activeStepId: null,
  pendingInterrupt: null, // { step, question, options, allow_free_text }

  threads: [],
  threadsLoading: false,

  // ---- shared stream handlers -------------------------------------------
  _handlers: () => ({
    onNode: (id) => {
      if (!id) return;
      // Only ever move forward. A resumed *_choose node re-emits the step we
      // just answered; ignoring backward events keeps the loading label on the
      // section actually being worked on next.
      const cur = stageIndex(get().activeStepId);
      const next = stageIndex(id);
      if (next === -1 || next >= cur) set({ activeStepId: id });
    },
    // Token frames still arrive but are intentionally dropped: the UI shows a
    // stage label instead of raw model output, and accumulating an unbounded
    // string re-rendered the tree on every chunk for something never displayed.
    onToken: () => {},
    onInterrupt: (payload) =>
      set({ pendingInterrupt: payload, activeStepId: payload?.step || get().activeStepId }),
    onError: (message) => set({ error: message }),
    onState: (state) => {
      if (!state) return;
      set({
        graphState: state,
        activeStepId: state.current_step || get().activeStepId,
        // The graph only stays parked if the run ended awaiting input.
        pendingInterrupt:
          state._status === 'awaiting_input' ? get().pendingInterrupt : null,
      });
    },
  }),

  // ---- actions -----------------------------------------------------------
  initiateTrip: async (form) => {
    const threadId = makeThreadId();
    localStorage.setItem(LAST_THREAD_KEY, threadId);
    set({
      loading: true,
      error: null,
      graphState: null,
      pendingInterrupt: null,
      threadId,
      activeStepId: 'router',
      isStreaming: false,
    });

    try {
      const res = await apiStream('/api/trip/start', { thread_id: threadId, ...form });

      // loading -> false and isStreaming -> true in the SAME update. Setting
      // them separately left a frame where both were false with graphState
      // still null, which made App re-render the setup form mid-run.
      set({ loading: false, isStreaming: true });
      await consumeStream(res, get()._handlers());
      set({ isStreaming: false });
      get().loadThreads();
    } catch (err) {
      set({
        error: err.message || 'Something went wrong starting the trip.',
        loading: false,
        isStreaming: false,
      });
    }
  },

  submitIntervention: async (value) => {
    const { threadId } = get();
    if (!threadId || !value) return;
    // Advance the stage label optimistically. Otherwise, between clicking
    // "choose hotel" and the next node emitting, the loading text still reads
    // "Looking for places to stay…" — describing the step you just finished.
    // NEXT_STEP maps the step you answered to the one about to run.
    const NEXT_STEP = {
      hitl_budget_prompt: 'researching',
      hitl_transport_prompt: 'hitl_accommodation_prompt',
      hitl_accommodation_prompt: 'hitl_food_prompt',
      hitl_food_prompt: 'hitl_activities_prompt',
      hitl_activities_prompt: 'synthesizing',
    };
    const next = NEXT_STEP[get().pendingInterrupt?.step];
    set({
      error: null,
      isStreaming: true,
      pendingInterrupt: null,
      ...(next ? { activeStepId: next } : {}),
    });

    try {
      const res = await apiStream('/api/trip/continue', {
        thread_id: threadId,
        user_input: value,
      });

      await consumeStream(res, get()._handlers());
      set({ isStreaming: false });
      get().loadThreads();
    } catch (err) {
      set({
        error: err.message || 'Something went wrong resuming the trip.',
        isStreaming: false,
      });
    }
  },

  // ---- thread history ----------------------------------------------------
  loadThreads: async () => {
    set({ threadsLoading: true });
    try {
      const data = await apiJson('/api/threads');
      set({ threads: data.threads || [], threadsLoading: false });
    } catch {
      set({ threadsLoading: false });
    }
  },

  /** Rehydrate a past thread's full state from the Postgres checkpoint. */
  openThread: async (threadId) => {
    set({ loading: true, error: null });
    try {
      const { state, pending_interrupt } = await apiJson(`/api/threads/${threadId}`);

      localStorage.setItem(LAST_THREAD_KEY, threadId);
      set({
        threadId,
        graphState: state,
        pendingInterrupt: pending_interrupt || null,
        activeStepId: pending_interrupt?.step || state?.current_step || null,
        loading: false,
        isStreaming: false,
      });
    } catch (err) {
      set({ error: err.message || 'Could not open that trip.', loading: false });
    }
  },

  deleteThread: async (threadId) => {
    try {
      await apiFetch(`/api/threads/${threadId}`, { method: 'DELETE' });
    } catch {
      /* non-fatal */
    }
    if (get().threadId === threadId) get().resetStore();
    get().loadThreads();
  },

  /** Reopen whatever thread was active before the last page refresh. */
  restoreLastThread: async () => {
    const last = localStorage.getItem(LAST_THREAD_KEY);
    if (last) await get().openThread(last);
  },

  /** Called on logout so the next user never sees the previous one's trips. */
  clearSessionData: () => {
    localStorage.removeItem(LAST_THREAD_KEY);
    set({
      graphState: null, loading: false, isStreaming: false, error: null,
      threadId: null, activeStepId: null,
      pendingInterrupt: null, threads: [], threadsLoading: false,
    });
  },

  resetStore: () => {
    localStorage.removeItem(LAST_THREAD_KEY);
    set({
      graphState: null,
      loading: false,
      isStreaming: false,
      error: null,
      threadId: null,
      activeStepId: null,
      pendingInterrupt: null,
    });
  },
}));
