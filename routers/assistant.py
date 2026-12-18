"""Validate permission, origin and consent before any model call."""

from typing import Annotated

from fastapi import APIRouter, Request
from fastapi.responses import JSONResponse
from pydantic import AfterValidator, BaseModel, ConfigDict, Field, ValidationError

import app_config
from routers.auth import require_auth, same_origin
from services import assistant_service as assistant

router = APIRouter(prefix="/api/assistant")
MAX_BODY_BYTES = 256 * 1024
NO_STORE = {"Cache-Control": "no-store"}


class _Input(BaseModel):
    model_config = ConfigDict(strict=True, extra="forbid", hide_input_in_errors=True)
    consent: bool


class PlanInput(_Input):
    request: Annotated[str, Field(min_length=1, max_length=1000), AfterValidator(assistant.checked_text)]


Title = Annotated[str, Field(min_length=1, max_length=400), AfterValidator(assistant.checked_text)]


class CompareInput(_Input):
    titles: list[Title] = Field(min_length=2, max_length=50)


def _error(status: int, message: str):
    return JSONResponse({"error": message}, status_code=status, headers=NO_STORE)


async def _handle(request: Request, schema: type[_Input]):
    auth = await require_auth(request)
    if auth:
        auth.headers.update(NO_STORE)
        return auth
    if not same_origin(request):
        return _error(403, "허용되지 않은 요청입니다.")
    if not app_config.ASSISTANT_ENABLED:
        return _error(503, "AI 보조 기능이 비활성화되어 있습니다.")
    if request.headers.get("content-type", "").split(";")[0].strip().lower() != "application/json":
        return _error(415, "JSON 형식으로 요청해주세요.")

    # Avoid returning the submitted content in FastAPI's default validation errors.
    raw = bytearray()
    async for chunk in request.stream():
        if len(raw) + len(chunk) > MAX_BODY_BYTES:
            return _error(413, "요청 크기가 너무 큽니다.")
        raw.extend(chunk)
    try:
        body = schema.model_validate_json(raw)
    except ValidationError:
        return _error(400, "입력 형식과 전송 동의를 확인해주세요. URL이나 줄바꿈은 제외해주세요.")
    if body.consent is not True:
        return _error(400, "외부 AI 서비스에 전송하려면 동의가 필요합니다.")
    try:
        if isinstance(body, PlanInput):
            result = await assistant.plan(body.request)
        else:
            result = await assistant.compare(body.titles)
    except assistant.AssistantError as error:
        return _error(error.status, str(error))
    return JSONResponse(result, headers=NO_STORE)


@router.post("/plan")
async def plan(request: Request):
    return await _handle(request, PlanInput)


@router.post("/compare")
async def compare(request: Request):
    return await _handle(request, CompareInput)
