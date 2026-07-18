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
import sys

if sys.platform == "win32":
    asyncio.set_event_loop_policy(asyncio.WindowsSelectorEventLoopPolicy())

if __name__ == "__main__":
    import uvicorn

    # 127.0.0.1, never 0.0.0.0: this service trusts the X-User-Id header it is
    # given, so it must not be reachable from outside the machine. Express is
    # the only thing that should ever talk to it.
    uvicorn.run(
        "main:app",
        host="127.0.0.1",
        port=8000,
        reload=True,
        reload_dirs=["."],
    )
