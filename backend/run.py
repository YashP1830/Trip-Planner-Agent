"""
Dev entrypoint. Use this instead of `uvicorn main:app --reload` on Windows.

Why: psycopg's async connections use loop.add_reader(), which the default
Windows event loop (ProactorEventLoop) does not implement for sockets. Under
plain `uvicorn main:app`, uvicorn has already created and started the loop by
the time it imports your app, so main.py can't fix the policy from the inside --
it's too late. Setting it here, at module import, runs early enough.

The policy line deliberately sits OUTSIDE the __main__ guard: with --reload,
uvicorn spawns a worker subprocess which re-imports this module, and the worker
needs the policy too. The guard only stops uvicorn.run() from recursing.
"""

import asyncio
import os
import sys

if sys.platform == "win32":
    asyncio.set_event_loop_policy(asyncio.WindowsSelectorEventLoopPolicy())

if __name__ == "__main__":
    import uvicorn

    prod = os.environ.get("ENV", "dev").lower() == "production"

    # Locally we bind 127.0.0.1 so nothing off-machine can reach a service that
    # trusts the X-User-Id header. On Render each service gets its own host, so
    # we must bind 0.0.0.0 and use the injected $PORT — there the shared
    # INTERNAL_API_KEY (required on every route) is what keeps it locked down,
    # not the network boundary.
    host = os.environ.get("HOST", "0.0.0.0" if prod else "127.0.0.1")
    port = int(os.environ.get("PORT", "8000"))

    uvicorn.run(
        "main:app",
        host=host,
        port=port,
        reload=not prod,          # file-watch reload is a dev-only convenience
        reload_dirs=["."] if not prod else None,
    )
