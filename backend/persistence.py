"""
Postgres persistence layer.

Two things live in Postgres:

1. LangGraph checkpoints (via AsyncPostgresSaver). This is the thread-scoped
   short-term memory: every superstep of every thread is written, so a thread
   can be reloaded, inspected, resumed after an interrupt, or resumed after the
   server has been restarted entirely. MemorySaver could do none of that -- it
   lived in process memory and died with the process.

2. A small `trip_threads` index table. The checkpointer stores state *per
   thread_id* but gives no way to enumerate threads, which is exactly what a
   history sidebar needs. This table is that index.
"""

import os
from typing import Any, Dict, List, Optional

from psycopg.rows import dict_row
from psycopg_pool import AsyncConnectionPool
from langgraph.checkpoint.postgres.aio import AsyncPostgresSaver

DEFAULT_URI = "postgresql://tripplanner:tripplanner@localhost:5433/tripplanner"


def get_uri() -> str:
    uri = os.environ.get("POSTGRES_URI") or DEFAULT_URI
    # Neon and other hosted Postgres require TLS. If we're in production and the
    # caller forgot to add it, append sslmode=require so the connection isn't
    # rejected — a very common deploy footgun. Local Docker needs no SSL.
    if os.environ.get("ENV", "").lower() == "production" and "sslmode=" not in uri:
        uri += ("&" if "?" in uri else "?") + "sslmode=require"
    return uri


# One statement per entry. psycopg's execute() uses the extended query protocol,
# which accepts exactly one command per call -- a single string holding both the
# CREATE TABLE and the CREATE INDEX fails with
# "cannot insert multiple commands into a prepared statement".
THREADS_DDL = (
    """
    CREATE TABLE IF NOT EXISTS trip_threads (
        thread_id   TEXT PRIMARY KEY,
        user_id     TEXT NOT NULL,
        title       TEXT NOT NULL DEFAULT 'Untitled trip',
        place       TEXT,
        num_people  INTEGER,
        days        INTEGER,
        status      TEXT NOT NULL DEFAULT 'running',
        created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
        updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
    )
    """,
    # Phase 2 migration: trips predate user accounts. Anything already in the
    # table has no owner and cannot be attributed to anyone, so it is dropped
    # before user_id is enforced. Only ever removes pre-auth rows.
    """
    DO $$
    BEGIN
        IF NOT EXISTS (
            SELECT 1 FROM information_schema.columns
            WHERE table_name = 'trip_threads' AND column_name = 'user_id'
        ) THEN
            DELETE FROM trip_threads;
            ALTER TABLE trip_threads ADD COLUMN user_id TEXT NOT NULL;
        END IF;
    END $$
    """,
    """
    CREATE INDEX IF NOT EXISTS trip_threads_user_updated_idx
        ON trip_threads (user_id, updated_at DESC)
    """,
    # ---- phase 4: long-term memory ----
    # One row per user. `stats` is recomputed from trip_history (never
    # incremented in place, so it cannot drift out of sync); `narrative` is the
    # LLM summary. Personal fields are user-owned and never overwritten by
    # inference.
    """
    CREATE TABLE IF NOT EXISTS traveler_profiles (
        user_id      TEXT PRIMARY KEY,
        display_name TEXT,
        country      TEXT,
        age          INTEGER,
        stats        JSONB NOT NULL DEFAULT '{}'::jsonb,
        narrative    TEXT,
        created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
        updated_at   TIMESTAMPTZ NOT NULL DEFAULT now()
    )
    """,
    # Append-only record of finished trips. Keeping the raw rows means stats can
    # always be recomputed from scratch -- important when the derivation logic
    # changes, or when the user resets and rebuilds their profile.
    """
    CREATE TABLE IF NOT EXISTS trip_history (
        id            BIGSERIAL PRIMARY KEY,
        user_id       TEXT NOT NULL,
        thread_id     TEXT NOT NULL UNIQUE,
        origin        TEXT,
        place         TEXT,
        region        TEXT,
        days          INTEGER,
        num_people    INTEGER,
        time_of_year  TEXT,
        budget_choice TEXT,
        selections    JSONB NOT NULL DEFAULT '{}'::jsonb,
        completed_at  TIMESTAMPTZ NOT NULL DEFAULT now()
    )
    """,
    # Phase 5 added `origin`. ADD COLUMN IF NOT EXISTS is additive and safe to
    # re-run, so existing history survives -- unlike the phase 2 user_id
    # migration, nothing here needs deleting.
    """
    ALTER TABLE trip_history ADD COLUMN IF NOT EXISTS origin TEXT
    """,
    """
    CREATE INDEX IF NOT EXISTS trip_history_user_idx
        ON trip_history (user_id, completed_at DESC)
    """,
)


class Persistence:
    """Owns the connection pool, the checkpointer, and the thread index."""

    def __init__(self) -> None:
        self.pool: Optional[AsyncConnectionPool] = None
        self.checkpointer: Optional[AsyncPostgresSaver] = None

    async def open(self) -> AsyncPostgresSaver:
        # autocommit + prepare_threshold=0 are required by the LangGraph
        # Postgres saver: it issues its own transaction control and pgbouncer-
        # style poolers choke on prepared statements.
        self.pool = AsyncConnectionPool(
            conninfo=get_uri(),
            min_size=1,
            max_size=int(os.environ.get("POSTGRES_POOL_MAX", "10")),
            open=False,
            kwargs={
                "autocommit": True,
                "prepare_threshold": 0,
                "row_factory": dict_row,
            },
        )
        await self.pool.open(wait=True, timeout=30)

        self.checkpointer = AsyncPostgresSaver(self.pool)
        await self.checkpointer.setup()          # creates LangGraph's tables

        async with self.pool.connection() as conn:
            for stmt in THREADS_DDL:             # creates our thread index
                await conn.execute(stmt)

        return self.checkpointer

    async def close(self) -> None:
        if self.pool is not None:
            await self.pool.close()
            self.pool = None
            self.checkpointer = None

    # ---------------- thread index ----------------

    # Every method below takes user_id and filters on it. Ownership is enforced
    # in the WHERE clause rather than checked separately, so a request for
    # someone else's thread returns "not found" instead of leaking its
    # existence -- and there is no code path that forgets the check.

    async def upsert_thread(
        self, thread_id: str, *, user_id: str, title: str,
        place: str, num_people: int, days: int,
    ) -> None:
        async with self.pool.connection() as conn:
            await conn.execute(
                """
                INSERT INTO trip_threads
                    (thread_id, user_id, title, place, num_people, days)
                VALUES (%s, %s, %s, %s, %s, %s)
                ON CONFLICT (thread_id) DO UPDATE
                    SET title = EXCLUDED.title,
                        place = EXCLUDED.place,
                        num_people = EXCLUDED.num_people,
                        days = EXCLUDED.days,
                        updated_at = now()
                    WHERE trip_threads.user_id = EXCLUDED.user_id
                """,
                (thread_id, user_id, title, place, num_people, days),
            )

    async def touch_thread(self, thread_id: str, status: str, user_id: str) -> None:
        async with self.pool.connection() as conn:
            await conn.execute(
                "UPDATE trip_threads SET status = %s, updated_at = now() "
                "WHERE thread_id = %s AND user_id = %s",
                (status, thread_id, user_id),
            )

    async def owns_thread(self, thread_id: str, user_id: str) -> bool:
        async with self.pool.connection() as conn:
            cur = await conn.execute(
                "SELECT 1 FROM trip_threads WHERE thread_id = %s AND user_id = %s",
                (thread_id, user_id),
            )
            return await cur.fetchone() is not None

    async def list_threads(self, user_id: str, limit: int = 50) -> List[Dict[str, Any]]:
        async with self.pool.connection() as conn:
            cur = await conn.execute(
                """
                SELECT thread_id, title, place, num_people, days, status,
                       created_at, updated_at
                FROM trip_threads
                WHERE user_id = %s
                ORDER BY updated_at DESC
                LIMIT %s
                """,
                (user_id, limit),
            )
            rows = await cur.fetchall()
        return [
            {
                **row,
                "created_at": row["created_at"].isoformat(),
                "updated_at": row["updated_at"].isoformat(),
            }
            for row in rows
        ]

    # ---------------- long-term memory ----------------

    async def get_profile(self, user_id: str) -> Optional[Dict[str, Any]]:
        async with self.pool.connection() as conn:
            cur = await conn.execute(
                """
                SELECT user_id, display_name, country, age, stats, narrative,
                       created_at, updated_at
                  FROM traveler_profiles
                 WHERE user_id = %s
                """,
                (user_id,),
            )
            row = await cur.fetchone()
        if not row:
            return None
        return {
            **row,
            "created_at": row["created_at"].isoformat(),
            "updated_at": row["updated_at"].isoformat(),
        }

    async def upsert_personal(
        self, user_id: str, *, display_name=None, country=None, age=None
    ) -> Dict[str, Any]:
        """
        Write the user-owned fields.

        COALESCE on the update side means a NULL argument leaves the existing
        value alone -- a PATCH of just `country` must not blank out the name.
        """
        async with self.pool.connection() as conn:
            await conn.execute(
                """
                INSERT INTO traveler_profiles (user_id, display_name, country, age)
                VALUES (%s, %s, %s, %s)
                ON CONFLICT (user_id) DO UPDATE
                    SET display_name = COALESCE(EXCLUDED.display_name, traveler_profiles.display_name),
                        country      = COALESCE(EXCLUDED.country,      traveler_profiles.country),
                        age          = COALESCE(EXCLUDED.age,          traveler_profiles.age),
                        updated_at   = now()
                """,
                (user_id, display_name, country, age),
            )
        return await self.get_profile(user_id)

    async def record_trip(self, user_id: str, thread_id: str, values: Dict[str, Any]) -> None:
        """
        Append a completed trip.

        ON CONFLICT DO NOTHING keyed on thread_id: reopening a finished thread
        re-runs the completion path, and without this the same trip would be
        counted repeatedly and skew every statistic.
        """
        import json as _json

        async with self.pool.connection() as conn:
            await conn.execute(
                """
                INSERT INTO trip_history
                    (user_id, thread_id, origin, place, region, days, num_people,
                     time_of_year, budget_choice, selections)
                VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s)
                ON CONFLICT (thread_id) DO NOTHING
                """,
                (
                    user_id, thread_id,
                    values.get("origin"),
                    values.get("place"), values.get("region"),
                    values.get("days"), values.get("num_people"),
                    values.get("time_of_year"), values.get("budget_choice"),
                    _json.dumps(values.get("selections") or {}),
                ),
            )

    async def list_trip_history(self, user_id: str, limit: int = 25) -> List[Dict[str, Any]]:
        async with self.pool.connection() as conn:
            cur = await conn.execute(
                """
                SELECT origin, place, region, days, num_people, time_of_year,
                       budget_choice, selections, completed_at
                  FROM trip_history
                 WHERE user_id = %s
                 ORDER BY completed_at DESC
                 LIMIT %s
                """,
                (user_id, limit),
            )
            rows = await cur.fetchall()
        return [{**r, "completed_at": r["completed_at"].isoformat()} for r in rows]

    async def save_derived(self, user_id: str, stats: Dict[str, Any], narrative: str) -> None:
        import json as _json

        async with self.pool.connection() as conn:
            await conn.execute(
                """
                INSERT INTO traveler_profiles (user_id, stats, narrative)
                VALUES (%s, %s, %s)
                ON CONFLICT (user_id) DO UPDATE
                    SET stats = EXCLUDED.stats,
                        narrative = COALESCE(EXCLUDED.narrative, traveler_profiles.narrative),
                        updated_at = now()
                """,
                (user_id, _json.dumps(stats), narrative or None),
            )

    async def reset_learned(self, user_id: str) -> None:
        """
        Forget inferred behaviour, keep the person.

        Deletes trip history and clears stats/narrative, but leaves name,
        country and age intact -- the user asked to reset what was *inferred*
        about them, not to erase who they are.
        """
        async with self.pool.connection() as conn:
            await conn.execute("DELETE FROM trip_history WHERE user_id = %s", (user_id,))
            await conn.execute(
                """
                UPDATE traveler_profiles
                   SET stats = '{}'::jsonb, narrative = NULL, updated_at = now()
                 WHERE user_id = %s
                """,
                (user_id,),
            )

    async def delete_thread(self, thread_id: str, user_id: str) -> bool:
        async with self.pool.connection() as conn:
            cur = await conn.execute(
                "DELETE FROM trip_threads WHERE thread_id = %s AND user_id = %s",
                (thread_id, user_id),
            )
            if cur.rowcount == 0:
                return False  # not theirs, or does not exist -- delete nothing
            # Drop the checkpoint rows too so the thread is fully gone.
            for table in ("checkpoint_writes", "checkpoint_blobs", "checkpoints"):
                await conn.execute(
                    f"DELETE FROM {table} WHERE thread_id = %s", (thread_id,)
                )
            return True


persistence = Persistence()
