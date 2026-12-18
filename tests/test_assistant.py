import asyncio
import json
import time
import unittest
from datetime import datetime
from unittest.mock import AsyncMock, patch

import httpx
from fastapi import FastAPI
from fastapi.testclient import TestClient

import app_config
from routers.assistant import MAX_BODY_BYTES, router
from services import assistant_service as service

PLAN = "/api/assistant/plan"
COMPARE = "/api/assistant/compare"
ASK = {"request": "어제부터 오늘까지 방송 심의 보도", "consent": True}
TITLES = ["방송위원회 안건 의결 예정", "방송위원회 안건 의결 완료"]
PAIR = {"left": 1, "right": 2, "left_quote": "의결 예정", "right_quote": "의결 완료"}


def completed(data):
    return {"status": "completed", "output": [
        {"type": "reasoning"},
        {"type": "message", "content": [{"type": "output_text", "text": json.dumps(data)}]},
    ]}


class AssistantTests(unittest.TestCase):
    def setUp(self):
        self.enterContext(patch.multiple(app_config, ASSISTANT_ENABLED=True,
                                         OPENAI_API_KEY="mock-key", OPENAI_MODEL="mock-model"))
        self.send = self.enterContext(patch("httpx.AsyncClient.send", new_callable=AsyncMock))
        self.send.side_effect = AssertionError("Unexpected outbound request")
        app = FastAPI()
        app.state.sessions = {"mock-session": time.monotonic() + 60}
        app.include_router(router)
        self.client = TestClient(app)
        self.addCleanup(self.client.close)
        self.client.cookies.set("access_token", "mock-session")

    def respond(self, data, status=200):
        self.send.side_effect = lambda request, **_: httpx.Response(status, request=request, json=data)

    def test_permission_origin_feature_flag_and_consent(self):
        for url, body in [(PLAN, ASK), (COMPARE, {"titles": TITLES, "consent": True})]:
            with self.subTest(url=url):
                self.client.cookies.clear()
                self.assertEqual(self.client.post(url, json=body).status_code, 401)
                self.client.cookies.set("access_token", "mock-session")
                response = self.client.post(url, json=body, headers={"Origin": "https://outside.test"})
                self.assertEqual(response.status_code, 403)
                with patch.object(app_config, "ASSISTANT_ENABLED", False):
                    self.assertEqual(self.client.post(url, json=body).status_code, 503)
                for consent in (False, "true", 1, None):
                    rejected = self.client.post(url, json={**body, "consent": consent})
                    self.assertEqual(rejected.status_code, 400)
                    self.assertEqual(rejected.headers["cache-control"], "no-store")
                self.assertEqual(self.client.post(url, json={k: v for k, v in body.items()
                                                              if k != "consent"}).status_code, 400)
        self.send.assert_not_awaited()

    def test_bad_input_never_sent_or_echoed(self):
        for text in (" ", "가" * 1001, "https://example.com/secret", "제목\n개인 메모"):
            self.assertEqual(self.client.post(PLAN, json={**ASK, "request": text}).status_code, 400)
        for titles in ([], ["제목"], ["제목"] * 51, ["가" * 401, "제목"], ["", "제목"],
                       [7, "기사"], ["링크 www.example.com", "제목"], ["기사", "본문\n메모"]):
            self.assertEqual(self.client.post(COMPARE, json={"consent": True, "titles": titles}).status_code, 400)
        private = "전송하지 않을 비공개 메모"
        response = self.client.post(COMPARE, json={"consent": True, "titles": TITLES, "memo": private})
        self.assertEqual(response.status_code, 400)
        self.assertNotIn(private, response.text)
        self.assertEqual(self.client.post(PLAN, data=ASK).status_code, 415)
        oversized = self.client.post(PLAN, json={**ASK, "request": "X" * MAX_BODY_BYTES})
        self.assertEqual(oversized.status_code, 413)
        self.send.assert_not_awaited()

    def test_korean_dates_and_one_fixed_stateless_call(self):
        self.respond(completed({"keywords": ["K-콘텐츠", '방송 +"심의"', "K-콘텐츠"],
                                "since": "D-1", "until": "D-0"}))
        with patch.object(service, "datetime") as clock:
            clock.now.return_value = datetime(2026, 1, 1, 0, 1, tzinfo=service.KST)
            response = self.client.post(PLAN, json=ASK, headers={"Origin": "http://testserver"})
            clock.now.assert_called_once_with(service.KST)
        self.assertEqual(response.json(), {"keywords": ["K-콘텐츠", '방송 +"심의"'],
                                           "since": "2025-12-31", "until": "2026-01-01"})
        self.assertEqual(response.headers["cache-control"], "no-store")
        self.send.assert_awaited_once()
        req = self.send.await_args.args[0]
        self.assertEqual(str(req.url), "https://api.openai.com/v1/responses")
        self.assertEqual(req.method, "POST")
        self.assertEqual(req.headers["authorization"], "Bearer mock-key")
        self.assertNotIn("cookie", req.headers)
        payload = json.loads(req.content)
        self.assertFalse(payload["store"])
        self.assertEqual(payload["model"], "mock-model")
        self.assertNotIn("tools", payload)
        self.assertEqual(json.loads(payload["input"]), {"request": ASK["request"]})
        self.assertIn("2026-01-01", payload["instructions"])
        fmt = payload["text"]["format"]
        self.assertEqual(fmt["type"], "json_schema")
        self.assertIs(fmt["strict"], True)
        self.assertFalse(fmt["schema"]["additionalProperties"])

    def test_default_today_and_ambiguous_or_invalid_plan(self):
        plan = {"keywords": ["방송"], "since": "", "until": ""}
        self.respond(completed(plan))
        with patch.object(service, "datetime") as clock:
            clock.now.return_value = datetime(2026, 12, 18, tzinfo=service.KST)
            response = self.client.post(PLAN, json={"request": "방송 보도", "consent": True})
        self.assertEqual(response.json(), {**plan, "since": "2026-12-18", "until": "2026-12-18"})
        self.respond(completed({**plan, "keywords": []}))
        self.assertEqual(self.client.post(PLAN, json=ASK).status_code, 400)
        for invalid in ({"keywords": [" "]}, {"keywords": ["-광고"]}, {"keywords": ["가"] * 16},
                        {"keywords": ["가" * 301]}, {"keywords": ["https://example.com"]},
                        {"since": "2026-02-30"}, {"since": "2026-01-01", "until": "2025-12-31"},
                        {"until": "2099-01-02"}, {"since": "20260101"}, {"extra": 1}):
            with self.subTest(invalid=invalid):
                self.respond(completed({**plan, **invalid}))
                self.assertEqual(self.client.post(PLAN, json=ASK).status_code, 502)

    def test_only_exact_distinct_title_pairs_are_returned(self):
        titles = TITLES + [TITLES[0]]
        self.respond(completed({"pairs": [
            {**PAIR, "right": 1}, {**PAIR, "right": 3},
            {**PAIR, "left_quote": "안건", "right_quote": "안건"},
            PAIR, {**PAIR, "left": 2, "right": 1, "left_quote": "의결 완료", "right_quote": "의결 예정"}
        ]}))
        response = self.client.post(COMPARE, json={"titles": titles, "consent": True})
        self.assertEqual(response.json(), {"pairs": [PAIR]})
        payload = json.loads(self.send.await_args.args[0].content)
        self.assertEqual(json.loads(payload["input"]), {
            "titles": [{"id": i, "title": title} for i, title in enumerate(titles, 1)]})

    def test_wrong_id_type_range_or_invented_quote_fails_closed(self):
        for invalid in ({"left": True}, {"left": "1"}, {"right": 3}, {"left": 0}, {"left": -1},
                        {"left_quote": "예상"}, {"right_quote": " "}, {"url": "unexpected"}):
            with self.subTest(invalid=invalid):
                self.respond(completed({"pairs": [{**PAIR, **invalid}]}))
                response = self.client.post(COMPARE, json={"titles": TITLES, "consent": True})
                self.assertEqual(response.status_code, 502)
                self.assertNotIn("pairs", response.json())

    def test_failed_provider_never_retries_or_exposes_content(self):
        for status, data in ((429, {"detail": "private"}), (307, {}), (500, {}),
                             (200, {"status": "incomplete"}), (200, {"status": "completed", "output": [
                                 {"type": "message", "content": [{"type": "refusal", "refusal": "private"}]}]})):
            self.send.reset_mock()
            self.respond(data, status)
            response = self.client.post(PLAN, json=ASK)
            self.assertEqual(response.status_code, 502)
            self.assertNotIn("private", response.text)
            self.assertNotIn("mock-key", response.text)
            self.send.assert_awaited_once()
        self.send.side_effect = httpx.ReadTimeout("private")
        self.assertEqual(self.client.post(PLAN, json=ASK).status_code, 504)


class LimitTests(unittest.IsolatedAsyncioTestCase):
    async def test_shared_limit_rejects_without_queuing_and_releases_slots(self):
        started = asyncio.Event()
        release = asyncio.Event()

        async def hold(request, **kwargs):
            if send.await_count == 2:
                started.set()
            await release.wait()
            return httpx.Response(200, request=request, json=completed({"pairs": []}))

        with patch.multiple(app_config, ASSISTANT_ENABLED=True, OPENAI_API_KEY="mock", OPENAI_MODEL="mock"), \
                patch("httpx.AsyncClient.send", side_effect=hold) as send:
            tasks = [asyncio.create_task(service.compare(TITLES)) for _ in range(2)]
            try:
                await asyncio.wait_for(started.wait(), timeout=2)
                with self.assertRaises(service.AssistantError) as raised:
                    await service.plan("방송")
                self.assertEqual(raised.exception.status, 429)
                self.assertEqual(send.await_count, 2)
            finally:
                release.set()
                await asyncio.gather(*tasks)
            self.assertEqual(await service.compare(TITLES), {"pairs": []})
