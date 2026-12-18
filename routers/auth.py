import secrets
import time
from urllib.parse import urlsplit

from fastapi import APIRouter, Form, Request
from fastapi.responses import JSONResponse, RedirectResponse, Response

from app_config import APP_ACCESS_KEY

router = APIRouter()
SESSION_SECONDS = 12 * 60 * 60
MAX_SESSIONS = 256


def same_origin(request: Request) -> bool:
    origin = request.headers.get("origin")
    if not origin:
        return True
    try:
        source, target = urlsplit(origin), urlsplit(str(request.base_url))
        return (source.scheme, source.netloc) == (target.scheme, target.netloc)
    except ValueError:
        return False


def session_valid(request: Request) -> bool:
    """Only opaque IDs issued by this process authorize requests."""
    token = request.cookies.get("access_token")
    sessions = request.app.state.sessions
    if token and sessions.get(token, 0) > time.monotonic():
        return True
    sessions.pop(token, None)
    return False


async def require_auth(request: Request):
    if session_valid(request):
        return None
    if request.url.path.startswith("/api/"):
        return JSONResponse({"error": "인증이 만료되었습니다. 다시 로그인해주세요."}, status_code=401)
    return RedirectResponse("/login", status_code=303)


@router.get("/api/session", status_code=204, response_class=Response)
async def check_session(request: Request):
    response = await require_auth(request) or Response(status_code=204)
    response.headers["Cache-Control"] = "no-store"
    return response


@router.get("/login")
async def login_page(request: Request, error: str = ""):
    return request.app.state.templates.TemplateResponse(
        request=request, name="login.html", context={"error": error})


@router.post("/login")
async def login(request: Request, password: str = Form(..., max_length=256)):
    if not same_origin(request):
        return JSONResponse({"error": "허용되지 않은 요청입니다."}, status_code=403)
    if not APP_ACCESS_KEY.strip() or APP_ACCESS_KEY == "replace-with-your-own-password":
        return request.app.state.templates.TemplateResponse(
            request=request, name="login.html", context={"unconfigured": True}, status_code=503)
    if not secrets.compare_digest(password.encode(), APP_ACCESS_KEY.encode()):
        return RedirectResponse("/login?error=Invalid+Password", status_code=303)
    sessions = request.app.state.sessions
    sessions.pop(request.cookies.get("access_token"), None)
    now = time.monotonic()
    for key, deadline in list(sessions.items()):
        if deadline <= now:
            del sessions[key]
    while len(sessions) >= MAX_SESSIONS:
        del sessions[next(iter(sessions))]
    token = secrets.token_urlsafe(32)
    sessions[token] = now + SESSION_SECONDS
    response = RedirectResponse("/", status_code=303)
    response.set_cookie("access_token", token, max_age=SESSION_SECONDS, httponly=True, samesite="lax",
                        secure=request.url.scheme == "https")
    return response


@router.post("/logout")
async def logout(request: Request):
    if not same_origin(request):
        return JSONResponse({"error": "허용되지 않은 요청입니다."}, status_code=403)
    request.app.state.sessions.pop(request.cookies.get("access_token"), None)
    response = RedirectResponse("/login", status_code=303)
    response.delete_cookie("access_token", httponly=True, samesite="lax",
                           secure=request.url.scheme == "https")
    return response
