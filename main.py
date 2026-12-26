import asyncio
import os
import re
import secrets
import time
from collections import deque
from contextlib import asynccontextmanager, suppress
from dataclasses import dataclass
from datetime import datetime, timezone
from email.utils import parsedate_to_datetime
from pathlib import Path

from fastapi import FastAPI, Form, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse, RedirectResponse, Response, StreamingResponse
from fastapi.staticfiles import StaticFiles
from fastapi.templating import Jinja2Templates
from markupsafe import Markup, escape
from pydantic import BaseModel

from scraper import Failure, fetch_news, get_budget


@asynccontextmanager
async def lifespan(app):
    if not os.getenv("APP_ACCESS_KEY", "").strip():
        raise RuntimeError("APP_ACCESS_KEY required")
    task = asyncio.create_task(poll_naver_news_task())
    try:
        yield
    finally:
        task.cancel()
        with suppress(asyncio.CancelledError):
            await task


app = FastAPI(lifespan=lifespan, docs_url=None, redoc_url=None, openapi_url=None)
base = Path(__file__).resolve().parent
app.mount("/static", StaticFiles(directory=base / "static"), name="static")
templates = Jinja2Templates(directory=base / "templates")
SESSION_TTL = 8 * 3600


@dataclass
class Session:
    csrf: str
    expires: float


sessions = {}
attempts = {}
login_tokens = {}
codes = {"unauthorized": 401, "csrf": 403, "invalid_request": 400, "rate_limit": 429,
         "quota": 429, "network": 503, "naver_auth": 502, "upstream": 502, "internal": 500}


def error(code):
    return JSONResponse({"error": code}, status_code=codes[code])


@app.exception_handler(RequestValidationError)
async def invalid(request, exc):
    return error("invalid_request")


@app.exception_handler(Failure)
async def failed(request, exc):
    return error(exc.code)


def current(sid):
    session = sessions.get(sid)
    if session and session.expires > time.monotonic():
        return session
    sessions.pop(sid, None)


def matches(a, b):
    return bool(a and b) and secrets.compare_digest(a.encode(), b.encode())


class Access:
    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http":
            return await self.app(scope, receive, send)
        request = Request(scope)
        path = scope["path"]
        started = False

        async def private_send(message):
            nonlocal started
            if message["type"] == "http.response.start":
                started = True
                message["headers"].append((b"cache-control", b"no-store"))
                message["headers"].append((b"referrer-policy", b"no-referrer"))
            await send(message)

        try:
            if path != "/login" and not path.startswith("/static/"):
                sid = request.cookies.get("session")
                session = current(sid)
                if not session:
                    result = RedirectResponse("/login", 303) if path == "/" else error("unauthorized")
                    return await result(scope, receive, private_send)
                if request.method == "POST" and not matches(session.csrf, request.headers.get("X-CSRF-Token")):
                    return await error("csrf")(scope, receive, private_send)
                request.state.sid = sid
                request.state.session = session
            await self.app(scope, receive, private_send)
        except Exception:
            if not started:
                await error("internal")(scope, receive, private_send)


app.add_middleware(Access)


def cookie(response, name, value, ttl):
    response.set_cookie(name, value, max_age=ttl, httponly=True, samesite="strict",
                        secure=os.getenv("COOKIE_SECURE") != "0")


@app.get("/login")
async def login_page(request: Request):
    now = time.monotonic()
    for key, (_, deadline) in list(login_tokens.items()):
        if deadline <= now:
            login_tokens.pop(key)
    if len(login_tokens) >= 4096:
        login_tokens.pop(next(iter(login_tokens)))
    nonce, token = secrets.token_urlsafe(), secrets.token_urlsafe()
    login_tokens[nonce] = (token, now + 600)
    response = templates.TemplateResponse(request=request, name="login.html",
                                          context={"error": None, "csrf_token": token})
    cookie(response, "login_nonce", nonce, 600)
    return response


@app.post("/login")
async def login(request: Request, password: str = Form(""), csrf_token: str = Form("")):
    nonce = request.cookies.get("login_nonce")
    expected, deadline = login_tokens.get(nonce, ("", 0))
    now = time.monotonic()
    if deadline <= now or not matches(expected, csrf_token):
        return error("csrf")
    host = request.client.host if request.client else "unknown"
    for key, queue in list(attempts.items()):
        if queue[-1] <= now - 60:
            del attempts[key]
    recent = attempts.setdefault(host, deque())
    while recent and recent[0] <= now - 60:
        recent.popleft()
    if len(recent) >= 5:
        return error("rate_limit")
    access = os.getenv("APP_ACCESS_KEY", "")
    if not access.strip() or not matches(access, password):
        recent.append(now)
        return error("unauthorized")
    attempts.pop(host, None)
    login_tokens.pop(nonce, None)
    sessions.pop(request.cookies.get("session"), None)
    sid = secrets.token_urlsafe()
    sessions[sid] = Session(secrets.token_urlsafe(), now + SESSION_TTL)
    response = RedirectResponse("/", 303)
    cookie(response, "session", sid, SESSION_TTL)
    response.delete_cookie("login_nonce", secure=os.getenv("COOKIE_SECURE") != "0", httponly=True, samesite="strict")
    return response


@app.post("/logout")
async def logout(request: Request):
    sessions.pop(request.state.sid, None)
    response = Response(status_code=204)
    response.delete_cookie("session", secure=os.getenv("COOKIE_SECURE") != "0", httponly=True, samesite="strict")
    return response


@app.get("/")
async def home(request: Request):
    return templates.TemplateResponse(request=request, name="index.html",
                                      context={"csrf_token": request.state.session.csrf})


@app.get("/clippings-tab")
async def clippings_tab(request: Request):
    return templates.TemplateResponse(request=request, name="clippings_tab.html")

def time_ago(value):
    """
    Converts a datetime object or string into a 'human-readable' time difference.
    e.g., 'Just now', '5 minutes ago', '2 hours ago'.
    """
    try:
        if not value:
            return ""
        
        # Handle string input (Naver API format)
        if isinstance(value, str):
            try:
                dt = parsedate_to_datetime(value)
            except (ValueError, TypeError, OverflowError, IndexError):
                return value
        elif isinstance(value, datetime):
            dt = value
        else:
            return value

        if dt.tzinfo:
            now = datetime.now(timezone.utc)
        else:
            now = datetime.now()

        diff = now - dt
        seconds = diff.total_seconds()

        if seconds < 60:
            return "방금 전"
        elif seconds < 3600:
            minutes = int(seconds / 60)
            return f"{minutes}분 전"
        elif seconds < 86400:
            hours = int(seconds / 3600)
            return f"{hours}시간 전"
        elif seconds < 604800: # 7 days
            days = int(seconds / 86400)
            return f"{days}일 전"
        else:
            return dt.strftime("%Y-%m-%d")
    except (ValueError, TypeError, OverflowError):
        return ""


def highlight_keyword(text, keyword):
    if not keyword or not text:
        return escape(text or "")
    parts = re.split(f"({re.escape(keyword)})", str(text), flags=re.IGNORECASE)
    return Markup("").join(Markup('<mark class="highlight">{}</mark>').format(part)
                           if i % 2 else escape(part) for i, part in enumerate(parts))


templates.env.filters.update(time_ago=time_ago, highlight=highlight_keyword)


def clean(value):
    if not value or not value.strip() or len(value) > 512 or re.search(r"[\x00-\x1f\x7f]", value):
        raise Failure("invalid_request")
    return value.strip()


@app.post("/api/search")
@app.post("/search-results")
async def search(request: Request, keyword: str = Form(...), start: int = Form(1), refresh: bool = Form(False)):
    keyword = clean(keyword)
    page = await fetch_news(keyword, start=start, refresh=refresh)
    if request.url.path == "/api/search":
        return {"items": [item.model_dump() for item in page.items], "total": page.total}
    return templates.TemplateResponse(request=request, name="search_results.html",
                                      context={"items": page.items, "keyword": keyword, "start": start + 20})


# Scope each browser client ID to its authenticated session.
watchers = {}
connections = {}
last_seen = {}
history = deque(maxlen=50)
last_poll = {}
latest = {}


def active_keywords():
    return {kw for kw, clients in watchers.items()
            if any(c in connections and current(c[0]) for c in clients)}


@app.get("/api/status")
async def status():
    return get_budget().status(len(active_keywords()))


def prune():
    now = time.monotonic()
    for sid in list(sessions):
        current(sid)
    for client, seen in list(last_seen.items()):
        if not current(client[0]) or (client not in connections and now - seen >= 120):
            last_seen.pop(client)
            for clients in watchers.values():
                clients.discard(client)
    for kw in list(watchers):
        if not watchers[kw]:
            watchers.pop(kw)
            last_poll.pop(kw, None)
            latest.pop(kw, None)


async def poll_once():
    prune()
    active = active_keywords()
    if not active:
        return
    state = get_budget().status(len(active))
    if state["error"]:
        return
    for kw in sorted(active, key=lambda k: last_poll.get(k, -1)):
        if kw in last_poll and time.monotonic() - last_poll[kw] < state["interval_seconds"]:
            continue
        if not any(c in connections and current(c[0]) for c in watchers.get(kw, ())):
            continue
        last_poll[kw] = time.monotonic()
        page = await fetch_news(kw)
        if not page.items or kw not in watchers:
            continue
        link = page.items[0].link
        previous = latest.get(kw)
        latest[kw] = link
        if previous and previous != link:
            message = f"[{kw}] 관련 새로운 기사가 감지되었습니다."
            history.append((time.monotonic(), kw, message))
            for client in watchers[kw]:
                q = connections.get(client)
                if q and not q.full():
                    q.put_nowait(message)


async def poll_naver_news_task():
    while True:
        try:
            await poll_once()
        except Failure:
            pass  # Shared backoff and status are maintained by the Naver client.
        except Exception:
            print("Polling failed (internal)")
        await asyncio.sleep(5)


@app.get("/api/stream/notifications")
async def sse_notifications(request: Request, client_id: str = ""):
    client = (request.state.sid, clean(client_id))

    async def events():
        q = asyncio.Queue(maxsize=50)
        connections[client] = q
        now = last_seen[client] = time.monotonic()
        try:
            yield f"data: connected:{client[1]}\n\n"
            for ts, kw, msg in list(history):
                if current(client[0]) and client in watchers.get(kw, ()) and now - ts < 120:
                    yield f"data: {msg}\n\n"
            while current(client[0]) and connections.get(client) is q:
                try:
                    message = await asyncio.wait_for(q.get(), timeout=30)
                    event = f"data: {message}\n\n"
                except asyncio.TimeoutError:
                    event = ": ping\n\n"
                if current(client[0]) and connections.get(client) is q:
                    yield event
        finally:
            if connections.get(client) is q:
                connections.pop(client)
                last_seen[client] = time.monotonic()

    return StreamingResponse(events(), media_type="text/event-stream")


@app.post("/api/watch")
async def watch(request: Request, keyword: str = Form(...), client_id: str = Form(...)):
    client = (request.state.sid, clean(client_id))
    keyword = clean(keyword)
    last_seen[client] = time.monotonic()
    watchers.setdefault(keyword, set()).add(client)
    return {"status": "success", "keyword": keyword}


@app.post("/api/unwatch")
async def unwatch(request: Request, keyword: str = Form(...), client_id: str = Form(...)):
    watchers.get(clean(keyword), set()).discard((request.state.sid, clean(client_id)))
    prune()
    return {"status": "success"}


class SyncWatchRequest(BaseModel):
    client_id: str
    keywords: list[str]


@app.post("/api/sync-watch")
async def sync_watch(request: Request, data: SyncWatchRequest):
    client = (request.state.sid, clean(data.client_id))
    keywords = {clean(kw) for kw in data.keywords}
    last_seen[client] = time.monotonic()
    for clients in watchers.values():
        clients.discard(client)
    for kw in keywords:
        watchers.setdefault(kw, set()).add(client)
    prune()
    return {"status": "success", "count": len(keywords)}
