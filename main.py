import asyncio
import json
import os
import re
import secrets
import time
from collections import OrderedDict, deque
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

from scraper import Failure, fetch_news, get_budget, split_query
from period_search import collect_articles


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
                message["headers"].append((b"content-security-policy",
                                           b"img-src 'self' data: blob:; object-src 'none'; "
                                           b"base-uri 'self'; frame-ancestors 'none'; form-action 'self'"))
                if path in ("/login", "/logout") and "access_token" in request.cookies:
                    expired = Response()
                    expired.delete_cookie("access_token", path="/", httponly=True,
                                          secure=os.getenv("COOKIE_SECURE") != "0", samesite="strict")
                    message["headers"].append((b"set-cookie", expired.headers["set-cookie"].encode("ascii")))
            await send(message)

        try:
            if path not in ("/login", "/healthz") and not path.startswith("/static/"):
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


@app.get("/healthz")
async def health():
    return {"status": "ok"}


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
    if host not in attempts and len(attempts) >= 4096:
        return error("rate_limit")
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
    prune()
    if len(sessions) >= 4096:
        return error("rate_limit")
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
    prune()
    response = Response(status_code=204)
    response.delete_cookie("session", secure=os.getenv("COOKIE_SECURE") != "0", httponly=True, samesite="strict")
    return response


@app.get("/api/session")
async def session_status():
    return {"authenticated": True}


def render_page(request, name, **context):
    return templates.TemplateResponse(request=request, name=name,
                                      context=dict(context, csrf_token=request.state.session.csrf,
                                                   assistant_enabled=False))


@app.get("/")
async def home(request: Request):
    defaults = os.getenv("DEFAULT_KEYWORDS", "방송미디어통신심의위원회,방송미디어통신위원회,과방위")
    return render_page(request, "index.html",
                       default_keywords=[kw.strip() for kw in defaults.split(",") if kw.strip()],
                       storage_notice="작성 중인 클리핑은 현재 브라우저에 저장됩니다. 완성본은 파일로 보관할 수 있습니다.")


@app.get("/clippings-tab")
async def clippings_tab(request: Request):
    return render_page(request, "clippings_tab.html", storage_notice="알림 설정은 현재 브라우저에 저장됩니다.")


@app.get("/alerts-tab")
async def alerts_tab(request: Request):
    return render_page(request, "alerts_tab.html", storage_notice="알림 설정은 현재 브라우저에 저장됩니다.")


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
        return escape(str(text or ""))
    term = split_query(keyword)[0]
    parts = re.split(f"({re.escape(term)})", str(text), flags=re.IGNORECASE)
    return Markup("").join(Markup("<mark>{}</mark>").format(part)
                           if i % 2 else escape(part) for i, part in enumerate(parts))


def title_confirmation(item):
    # The search feed does not independently verify a longer headline.
    return None


templates.env.filters.update(time_ago=time_ago, highlight=highlight_keyword,
                             title_confirmation=title_confirmation)


def clean(value):
    if not value or not value.strip() or len(value) > 512 or re.search(r"[\x00-\x1f\x7f]", value):
        raise Failure("invalid_request")
    return value.strip()


@app.post("/api/search")
@app.post("/search-results")
async def search(request: Request, keyword: str = Form(...), start: int = Form(1), refresh: bool = Form(False)):
    keyword = clean(keyword)
    split_query(keyword)
    page = await fetch_news(keyword, start=start, refresh=refresh)
    if request.url.path == "/api/search":
        return {"items": [item.model_dump() for item in page.items], "total": page.total,
                "raw_count": page.raw_count, "next_start": page.next_start, "has_more": page.has_more}
    return templates.TemplateResponse(request=request, name="search_results.html",
                                      headers={"X-Raw-Count": str(page.raw_count), "X-Total": str(page.total),
                                               "X-Next-Start": str(page.next_start),
                                               "X-Has-More": str(int(page.has_more))},
                                      context={"items": page.items, "keyword": keyword, "start": page.next_start,
                                               "mode": "latest", "page": page})


def period_response(result, keyword, since, until, chunked):
    limit = 100 if chunked else len(result.items)
    html = templates.get_template("search_results.html").render(
        items=result.items[:limit], keyword=keyword, mode="period", since=since, until=until)
    remaining = [dict(item.model_dump(), confirmation=title_confirmation(item), time_ago=time_ago(item.pubDate))
                 for item in result.items[limit:]]
    return JSONResponse(dict(html=html, remaining=remaining, highlight_term=split_query(keyword)[0],
                             article_count=len(result.items), checked_count=result.checked_count,
                             complete=result.complete, limit_reached=not result.complete,
                             duplicate_count=result.duplicate_count, invalid_date_count=result.invalid_date_count))


@app.post("/api/search/collect")
async def collect(keyword: str = Form(...), since: str = Form(...), until: str = Form(""),
                  chunked: bool = Form(False)):
    keyword = clean(keyword)
    split_query(keyword)
    result = await collect_articles(keyword, since, until)
    return await asyncio.to_thread(period_response, result, keyword, since, until, chunked)


# A client is one page within one authenticated session.
REPLAY_SECONDS = 120
REPLAY_LIMIT = 100
MAX_CLIENTS = 512
MAX_KEYWORDS = 512
MAX_PER_PAGE = 64
SEEN_LIMIT = 2048
SEEN_SECONDS = 24 * 3600

watchers = {}
connections = {}
last_seen = {}
history = {}
last_poll = {}
latest = {}
delivered = {}


def active_keywords():
    return {kw for kw, clients in watchers.items()
            if any(c in connections and current(c[0]) for c in clients)}


@app.get("/api/status")
async def status():
    return get_budget().status(len(active_keywords()))


def expire_ids(ids, now):
    while ids and next(iter(ids.values())) <= now - SEEN_SECONDS:
        ids.popitem(last=False)


def remember(ids, aliases, now):
    expire_ids(ids, now)
    known = any(alias in ids for alias in aliases)
    for alias in aliases:
        ids[alias] = now
        ids.move_to_end(alias)
        if len(ids) > SEEN_LIMIT:
            ids.popitem(last=False)
    return known


def enqueue(queue, event):
    if queue.full():
        queue.get_nowait()
    queue.put_nowait(event)


def prune():
    now = time.monotonic()
    for sid in list(sessions):
        current(sid)
    for nonce, (_, deadline) in list(login_tokens.items()):
        if deadline <= now:
            del login_tokens[nonce]
    for host, recent in list(attempts.items()):
        if not recent or recent[-1] <= now - 60:
            del attempts[host]
    for client, seen in list(last_seen.items()):
        if not current(client[0]) or now - seen >= REPLAY_SECONDS:
            last_seen.pop(client)
            q = connections.pop(client, None)
            if q:
                enqueue(q, None)
            history.pop(client, None)
            delivered.pop(client, None)
            for clients in watchers.values():
                clients.discard(client)
            continue
        events = history.get(client)
        while events and events[0][0] <= now - REPLAY_SECONDS:
            events.popleft()
        if client in delivered:
            expire_ids(delivered[client], now)
    for kw in list(watchers):
        if not watchers[kw]:
            watchers.pop(kw)
            last_poll.pop(kw, None)
            latest.pop(kw, None)
        elif kw in latest:
            expire_ids(latest[kw], now)


def register(client):
    if client not in last_seen and len(last_seen) >= MAX_CLIENTS:
        raise Failure("rate_limit")
    last_seen[client] = time.monotonic()


def subscriptions(client):
    return {kw for kw, clients in watchers.items() if client in clients}


def set_watches(client, keywords):
    prune()
    if len(keywords) > MAX_PER_PAGE:
        raise Failure("invalid_request")
    for keyword in keywords:
        split_query(keyword)
    removed = subscriptions(client) - keywords
    orphaned = {kw for kw in removed if watchers[kw] == {client}}
    if len((watchers.keys() - orphaned) | keywords) > MAX_KEYWORDS:
        raise Failure("rate_limit")
    register(client)
    for kw in removed:
        watchers[kw].discard(client)
    if removed and client in history:
        history[client] = deque((entry for entry in history[client] if entry[1]["keyword"] in keywords),
                                maxlen=REPLAY_LIMIT)
    for kw in keywords:
        watchers.setdefault(kw, set()).add(client)
    prune()


def notify(client, keyword, item, now):
    if not current(client[0]) or remember(delivered.setdefault(client, OrderedDict()), item.aliases, now):
        return
    data = dict(type="article", event_id=secrets.token_hex(16), article_id=item.article_id,
                keyword=keyword, timestamp=datetime.now(timezone.utc).isoformat(), item=item.model_dump())
    entry = (now, data)
    history.setdefault(client, deque(maxlen=REPLAY_LIMIT)).append(entry)
    if client in connections:
        enqueue(connections[client], entry)


async def poll_once():
    prune()
    active = active_keywords()
    if not active:
        return
    state = get_budget().status(len(active))
    if state["error"]:
        return
    for kw in sorted(active, key=lambda k: (last_poll.get(k, -1), k)):
        if kw in last_poll and time.monotonic() - last_poll[kw] < state["interval_seconds"]:
            continue
        clients = watchers.get(kw)
        if not clients or not any(c in connections and current(c[0]) for c in clients):
            continue
        last_poll[kw] = time.monotonic()
        page = await fetch_news(kw)
        # Unwatch/re-watch may replace the subscription while this request is in flight.
        if watchers.get(kw) is not clients:
            continue
        baseline = kw not in latest
        ids = latest.setdefault(kw, OrderedDict())
        now = time.monotonic()
        for item in page.items:
            if remember(ids, item.aliases, now) or baseline:
                continue
            for client in clients:
                notify(client, kw, item, now)


async def poll_naver_news_task():
    while True:
        try:
            await poll_once()
        except Failure:
            pass  # Shared backoff and status are maintained by the Naver client.
        except Exception:
            print("Polling failed (internal)")
        await asyncio.sleep(5)


def sse(data):
    prefix = f"id: {data['event_id']}\n" if "event_id" in data else ""
    return prefix + "data: " + json.dumps(data, ensure_ascii=False) + "\n\n"


def authorized(client, entry):
    ts, data = entry
    return (time.monotonic() - ts < REPLAY_SECONDS
            and client in watchers.get(data["keyword"], ())
            and entry in history.get(client, ()))


@app.get("/api/stream/notifications")
async def sse_notifications(request: Request, client_id: str = "", last_event_id: str = ""):
    client = (request.state.sid, clean(client_id))
    cursor = request.headers.get("last-event-id") or last_event_id
    prune()
    register(client)

    async def events():
        if not current(client[0]) or client not in last_seen:
            return
        old = connections.get(client)
        if old:
            enqueue(old, None)
        q = connections[client] = asyncio.Queue(maxsize=REPLAY_LIMIT)
        replay = list(history.get(client, ()))
        for i, (_, data) in enumerate(replay):
            if data["event_id"] == cursor:
                replay = replay[i + 1:]
                break

        def alive():
            return connections.get(client) is q and current(client[0])

        try:
            yield sse(dict(type="connected", replay_seconds=REPLAY_SECONDS, replay_limit=REPLAY_LIMIT))
            for entry in replay:
                if not alive():
                    return
                if authorized(client, entry):
                    last_seen[client] = time.monotonic()
                    yield sse(entry[1])
            next_ping = time.monotonic() + 20
            while alive():
                try:
                    entry = await asyncio.wait_for(q.get(), timeout=max(0, next_ping - time.monotonic()))
                except asyncio.TimeoutError:
                    if alive():
                        last_seen[client] = time.monotonic()
                        next_ping = last_seen[client] + 20
                        yield sse(dict(type="ping"))
                    continue
                if entry is None or not alive():
                    return
                if authorized(client, entry):
                    last_seen[client] = time.monotonic()
                    yield sse(entry[1])
        finally:
            if connections.get(client) is q:
                connections.pop(client)
                last_seen[client] = time.monotonic()

    return StreamingResponse(events(), media_type="text/event-stream", headers={"X-Accel-Buffering": "no"})


@app.post("/api/watch")
async def watch(request: Request, keyword: str = Form(...), client_id: str = Form(...)):
    prune()
    client = (request.state.sid, clean(client_id))
    keyword = clean(keyword)
    set_watches(client, subscriptions(client) | {keyword})
    return {"status": "success", "keyword": keyword}


@app.post("/api/unwatch")
async def unwatch(request: Request, keyword: str = Form(...), client_id: str = Form(...)):
    prune()
    client = (request.state.sid, clean(client_id))
    set_watches(client, subscriptions(client) - {clean(keyword)})
    return {"status": "success"}


class SyncWatchRequest(BaseModel):
    client_id: str
    keywords: list[str]


@app.post("/api/sync-watch")
async def sync_watch(request: Request, data: SyncWatchRequest):
    client = (request.state.sid, clean(data.client_id))
    keywords = {clean(kw) for kw in data.keywords}
    set_watches(client, keywords)
    return {"status": "success", "count": len(keywords)}
