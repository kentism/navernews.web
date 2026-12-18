import asyncio

from fastapi import APIRouter, Depends, Form, Request
from fastapi.responses import JSONResponse

from routers.auth import require_auth
from services.article_title_confirmation import issue_confirmation
from services.news_service import NEWS_API_LIMIT, NewsServiceError, fetch_news_page, get_naver_api_headers
from services.search_collection import collect_articles
from utils.template_filters import extract_highlight_keyword, time_ago

router = APIRouter()
INITIAL_PERIOD_CARDS = 100


@router.post("/api/search")
async def search_api(request: Request, keyword: str = Form(..., min_length=1, max_length=300),
                     start: int = Form(1, ge=1, le=NEWS_API_LIMIT),
                     headers: dict = Depends(get_naver_api_headers)):
    auth = await require_auth(request)
    if auth:
        return auth
    try:
        page = await fetch_news_page(keyword, headers, start=start,
                                     client=getattr(request.app.state, "naver_client", None))
    except NewsServiceError as exc:
        return JSONResponse({"error": str(exc)}, status_code=502)
    return {"items": [item.model_dump() for item in page.items], "total": page.total,
            "next_start": page.next_start, "has_more": page.has_more}


@router.post("/search-results")
async def search_results(request: Request, keyword: str = Form(..., min_length=1, max_length=300),
                         start: int = Form(1, ge=1, le=NEWS_API_LIMIT),
                         headers: dict = Depends(get_naver_api_headers)):
    auth = await require_auth(request)
    if auth:
        return auth
    try:
        page = await fetch_news_page(keyword, headers, start=start,
                                     client=getattr(request.app.state, "naver_client", None))
    except NewsServiceError as exc:
        return JSONResponse({"error": str(exc)}, status_code=502)
    return request.app.state.templates.TemplateResponse(
        request=request, name="search_results.html",
        context={"items": page.items, "keyword": keyword, "page": page, "mode": "latest"})


@router.post("/api/search/collect")
async def collect_search_results(request: Request, keyword: str = Form(..., min_length=1, max_length=300),
                                 since: str = Form(...), until: str = Form(""),
                                 chunked: bool = Form(False),
                                 headers: dict = Depends(get_naver_api_headers)):
    auth = await require_auth(request)
    if auth:
        return auth
    try:
        result = await collect_articles(keyword, headers, since, until,
                                        client=getattr(request.app.state, "naver_client", None))
    except ValueError as exc:
        return JSONResponse({"error": str(exc)}, status_code=400)
    except NewsServiceError as exc:
        return JSONResponse({"error": str(exc)}, status_code=502)
    limit = INITIAL_PERIOD_CARDS if chunked else NEWS_API_LIMIT
    return await asyncio.to_thread(period_response, request.app.state.templates, result, keyword, since, until, limit)


def period_response(templates, result, keyword, since, until, limit=INITIAL_PERIOD_CARDS):
    """Render only the first batch. Later cards retain the original signed title capability."""
    html = templates.get_template("search_results.html").render(
        items=result.items[:limit], keyword=keyword, mode="period", since=since, until=until)
    remaining = [
        {**item.model_dump(), "confirmation": issue_confirmation(item), "time_ago": time_ago(item.pubDate)}
        for item in result.items[limit:]
    ]
    return JSONResponse({
        "html": html, "remaining": remaining, "highlight_term": extract_highlight_keyword(keyword),
        "article_count": len(result.items), "checked_count": result.checked_count,
        "complete": result.complete, "limit_reached": result.limit_reached,
        "duplicate_count": result.duplicate_count, "invalid_date_count": result.invalid_date_count,
    }, headers={"Cache-Control": "no-store"})
