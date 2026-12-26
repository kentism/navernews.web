import asyncio
import hashlib
import html
import json
import math
import os
import re
import sqlite3
import time
from collections import OrderedDict
from dataclasses import dataclass
from datetime import datetime, timezone
from email.utils import parsedate_to_datetime
from pathlib import Path
from urllib.parse import parse_qsl, urlencode, urlsplit, urlunsplit

import httpx
from pydantic import BaseModel
# -- Domain Mapping --
DOMAIN_MAP = {
    "joongang.joins.com": "중앙일보", "hani.co.kr": "한겨레", "yna.co.kr": "연합뉴스",
    "chosun.com": "조선일보", "donga.com": "동아일보", "mediatoday.co.kr": "미디어오늘",
    "journalist.or.kr": "기자협회보", "hankookilbo.com": "한국일보", "mbn.mk.co.kr": "MBN",
    "newscj.com": "천지일보", "news.jtbc.co.kr": "JTBC", "mediaus.co.kr": "미디어스",
    "dailian.co.kr": "데일리안", "view.asiae.co.kr": "아시아경제", "newspim.com": "뉴스핌",
    "news1.kr": "뉴스1", "asiatoday.co.kr": "아시아경제", "news.tvchosun.com": "TV조선",
    "digitaltoday.co.kr": "디지털투데이", "biz.chosun.com": "조선비즈", "newsis.com": "뉴시스",
    "biz.heraldcorp.com": "헤럴드경제", "etoday.co.kr": "이투데이", "ichannela.com": "채널A",
    "news.kbs.co.kr": "KBS", "kukinews.com": "쿠키뉴스", "yonhapnewstv.co.kr": "연합뉴스TV",
    "segye.com": "세계일보", "munhwa.com": "문화일보", "joongang.co.kr": "중앙일보",
    "ytn.co.kr": "YTN", "seoul.co.kr": "서울신문", "sedaily.com": "서울경제",
    "fnnews.com": "파이낸셜뉴스", "news.tf.co.kr": "더팩트", "news.sbs.co.kr": "SBS",
    "etnews.com": "전자신문", "sisajournal-e.com": "시사저널e", "zdnet.co.kr": "지디넷코리아",
    "mk.co.kr": "매일경제", "biz.sbs.co.kr": "SBSBiz", "weekly.chosun.com": "주간조선",
    "kmib.co.kr": "국민일보", "mt.co.kr": "머니투데이", "khan.co.kr": "경향신문", "inews24.com": "아이뉴스24",
    "it.chosun.com": "IT조선", "edaily.co.kr": "이데일리", "newstapa.org": "뉴스타파", "busan.com": "부산일보",
    "hankyung.com": "한국경제", "dt.co.kr": "디지털타임스", "pdjournal.com": "PD저널", "sisajournal.com": "시사저널",
    "nownews.seoul.co.kr": "서울신문", "kado.net": "강원도민일보", "imaeil.com": "매일신문", "sports.khan.co.kr": "스포츠경향",
    "pressian.com": "프레시안", "imnews.imbc.com": "MBC", "nocutnews.co.kr": "노컷뉴스", "ddaily.co.kr": "디지털데일리",
    "news.naver.com": "네이버", "news.daum.net": "다음", "sports.chosun.com": "스포츠조선",
    "sports.seoul.co.kr": "스포츠서울", "sports.donga.com": "스포츠동아", "sports.kbs.co.kr": "KBS",
    "sports.sbs.co.kr": "SBS 스포츠", "sports.mk.co.kr": "매일경제 스포츠", "news.kmib.co.kr": "국민일보",
    "news.heraldcorp.com": "헤럴드경제", "news.khan.co.kr": "경향신문", "news.hankyung.com": "한국경제",
    "news.imaeil.com": "매일신문", "news.busan.com": "부산일보", "news.joins.com": "중앙일보",
    "news.mt.co.kr": "머니투데이", "news.edaily.co.kr": "이데일리", "news.unn.net": "한국대학신문",
    "news.kukinews.com": "쿠키뉴스", "news.ajunews.com": "아주경제", "news.wowtv.co.kr": "한국경제TV",
    "news.g-enews.com": "글로벌이코노믹", "news.mtn.co.kr": "머니투데이방송", "news.ebs.co.kr": "EBS",
    "news.mbc.co.kr": "MBC", "newstomato.com": "뉴스토마토", "naeil.com": "내일신문", "insight.co.kr": "인사이트",
    "radio.ytn.co.kr": "YTN", "thebell.co.kr": "더벨", "wowtv.co.kr": "한국경제TV", "daejoilbo.com": "대전일보",
    "kyeongin.com": "경인일보", "kyeonggi.com": "경기일보", "kyeongbuk.co.kr": "경북일보", "kyongnam.com": "경남신문",
    "jnilbo.com": "전북일보", "jnnews.co.kr": "전남일보", "newdaily.co.kr": "뉴데일리", "ohmynews.com": "오마이뉴스",
    "bloter.net": "블로터", "moneys.co.kr": "머니S", "daily.hankooki.com": "데일리한국", "mbn.co.kr": "MBN",
    "jibs.co.kr": "JIBS", "topstarnews.net": "톱스타뉴스", "kookje.co.kr": "국제신문"
}

class NewsItem(BaseModel):
    article_id: str
    aliases: list[str]
    title: str
    link: str
    description: str
    originallink: str = ""
    source: str = ""
    pubDate: str = ""
    domain: str = ""
    formatted_pubdate: str = ""


CUTOFF = datetime(2027, 1, 25, 7, tzinfo=timezone.utc).timestamp()
LIMIT = 5000
TTL = 60


def policy(now):
    if os.getenv("NAVER_POLICY") == "legacy" and now < CUTOFF:
        return "legacy"
    return "new"


class Failure(Exception):
    def __init__(self, code):
        super().__init__(code)
        self.code = code


class Budget:
    """Serialize reservations across processes sharing this local SQLite file."""
    def __init__(self, path):
        self.db = sqlite3.connect(path, isolation_level="IMMEDIATE", check_same_thread=False)
        self.db.execute("CREATE TABLE IF NOT EXISTS calls (at REAL)")
        self.db.execute("CREATE INDEX IF NOT EXISTS by_time ON calls(at)")
        self.cache = OrderedDict()
        self.pending = {}
        self.last_success = self.error = None
        self.failures = self.retry = 0

    def counts(self, now):
        return tuple(self.db.execute("SELECT count(*) FROM calls WHERE at > ?", (now - span,)).fetchone()[0]
                     for span in (86400, 1))

    def reserve(self, now):
        # No awaits between checking and committing, including across different keywords.
        with self.db:
            self.db.execute("DELETE FROM calls WHERE at <= ?", (now - 86400,))
            used, recent = self.counts(now)
            if used >= LIMIT:
                raise Failure("quota")
            if recent >= 20:
                raise Failure("rate_limit")
            self.db.execute("INSERT INTO calls VALUES (?)", (now,))

    def status(self, active, now=None):
        now = time.time() if now is None else now
        used, recent = self.counts(now)
        remaining = max(0, LIMIT - used)
        error = "quota" if not remaining else "rate_limit" if recent >= 20 else (
            self.error if now < self.retry else None)
        # Pace until reservations start expiring. Keep 20% for interactive requests.
        oldest = self.db.execute("SELECT min(at) FROM calls WHERE at > ?", (now - 86400,)).fetchone()[0]
        horizon = 86400 if oldest is None else max(1, oldest + 86400 - now)
        interval = max(120, math.ceil(86400 * active / (LIMIT * .8)),
                       math.ceil(horizon * active / max(1, remaining * .8)))
        return dict(used=used, remaining=remaining, limit=LIMIT, last_success=self.last_success,
                    interval_seconds=interval, limited=error in ("quota", "rate_limit"),
                    error=error, active_keywords=active, policy=policy(now))


budget = None


def get_budget():
    global budget
    if budget is None:
        key = hashlib.sha256(os.getenv("NAVER_CLIENT_ID", "").encode()).hexdigest()
        budget = Budget(Path.home() / f".naver-news-{key}.sqlite3")
    return budget


@dataclass
class Page:
    items: list[NewsItem]
    total: int
    raw_count: int
    next_start: int

    @property
    def has_more(self):
        return self.next_start > 0


def split_query(keyword):
    """Read complete quoted JSON terms and legacy +/-words only at word boundaries."""
    includes, excludes, base = [], [], []
    decoder = json.JSONDecoder()
    pos = 0
    while pos < len(keyword):
        if keyword[pos].isspace():
            pos += 1
            continue
        end = pos
        while end < len(keyword) and not keyword[end].isspace():
            end += 1
        token = keyword[pos:end]
        if len(token) > 1 and token[0] in "+-":
            term = token[1:]
            if term.startswith('"'):
                try:
                    term, end = decoder.raw_decode(keyword, pos + 1)
                    term.encode("utf-8")
                except (ValueError, UnicodeError):
                    raise Failure("invalid_request") from None
                if end < len(keyword) and not keyword[end].isspace():
                    raise Failure("invalid_request")
            if not term.strip():
                raise Failure("invalid_request")
            (includes if token[0] == "+" else excludes).append(term.strip())
        else:
            base.append(token)
        pos = end
    query = " ".join(base or includes)
    if not query:
        raise Failure("invalid_request")
    return query, includes, excludes


def canonical_url(url):
    """Canonicalize for identity only. Keep the validated source URL for navigation."""
    parts = urlsplit(url)
    host = parts.hostname.lower().rstrip(".")
    query = parse_qsl(parts.query, keep_blank_values=True)
    if host == "news.naver.com" or host.endswith(".news.naver.com"):
        match = re.fullmatch(r"/(?:mnews/)?article/(\d+)/(\d+)/?", parts.path)
        params = dict(query)
        oid, aid = match.groups() if match else (params.get("oid", ""), params.get("aid", ""))
        if oid.isdecimal() and aid.isdecimal():
            return f"https://n.news.naver.com/article/{oid}/{aid}"
    if ":" in host:
        host = f"[{host}]"
    if parts.port and (parts.scheme, parts.port) not in (("http", 80), ("https", 443)):
        host += f":{parts.port}"
    query = sorted((k, v) for k, v in query if not k.lower().startswith("utm_")
                   and k.lower() not in {"fbclid", "gclid", "dclid", "msclkid", "nclick", "trackingcode"})
    return urlunsplit((parts.scheme, host, parts.path or "/", urlencode(query), ""))


def article_aliases(*urls):
    return list(dict.fromkeys(hashlib.sha256(canonical_url(url).encode()).hexdigest()
                              for url in urls if url))


def safe_url(value):
    if not isinstance(value, str) or re.search(r'[\s\x00-\x1f\x7f\\<>"\x27]', value):
        return ""
    try:
        parts = urlsplit(value)
        if (parts.scheme in ("http", "https") and parts.hostname and parts.username is None
                and "%" not in parts.hostname and parts.port != 0):
            return value
    except ValueError:
        pass
    return ""


def published(value):
    try:
        dt = parsedate_to_datetime(value)
        return dt if dt.tzinfo else dt.replace(tzinfo=timezone.utc)
    except (ValueError, TypeError, OverflowError, IndexError):
        return datetime.min.replace(tzinfo=timezone.utc)


def parse_page(data, keyword, display, legacy, start=1):
    rows = data["items"]
    if not isinstance(rows, list) or "errorCode" in data:
        raise ValueError
    raw_count = min(display, len(rows))
    total = data.get("total", start - 1 + raw_count)
    if type(total) is not int or total < 0:
        raise ValueError
    _, includes, excludes = split_query(keyword)
    items = []
    valid = 0
    for row in rows[:display]:
        link = safe_url(row["link"])
        if not link:
            continue
        valid += 1
        original = safe_url(row.get("originallink"))
        domain = urlsplit(original or link).hostname.removeprefix("www.")
        title, description = [html.unescape(re.sub(r"<[^>]*>", "", value))
                              for value in (row["title"], row.get("description", ""))]
        text = (title + " " + description).casefold()
        if any(w.casefold() not in text for w in includes) or any(w.casefold() in text for w in excludes):
            continue
        raw = row.get("pubDate", "")
        dt = published(raw)
        formatted = raw if dt.year == 1 else f"{dt.year}년 {dt.month}월 {dt.day}일 {dt.hour}시 {dt.minute}분"
        aliases = article_aliases(link, original)
        items.append(NewsItem(article_id=aliases[0], aliases=aliases,
                              title=title, description=description, link=link, originallink=original,
                              source=row.get("source") or DOMAIN_MAP.get(domain, domain),
                              domain=domain, pubDate=raw, formatted_pubdate=formatted))
    if rows and not valid:
        raise ValueError
    items.sort(key=lambda item: published(item.pubDate), reverse=True)
    total = total if legacy else min(total, 200)
    following = start + raw_count
    more = raw_count > 0 and following <= min(total, 1000 if legacy else 181)
    return Page(items, total, raw_count, following if more else 0)


async def request_page(ledger, keyword, start, display, mode):
    headers = {"X-Naver-Client-Id": os.getenv("NAVER_CLIENT_ID"),
               "X-Naver-Client-Secret": os.getenv("NAVER_CLIENT_SECRET")}
    if not all(v and v.strip() and v.isascii() and v.isprintable() for v in headers.values()):
        raise Failure("naver_auth")
    params = dict(query=split_query(keyword)[0], display=display, start=start)
    if mode == "legacy":
        params["sort"] = "date"
    try:
        async with httpx.AsyncClient(timeout=10, trust_env=False) as client:
            if mode == "legacy" and policy(time.time()) != "legacy":
                if display > 20 or start > 181:
                    raise Failure("invalid_request")
                params.pop("sort")
                mode = "new"
            ledger.reserve(time.time())
            res = await client.get("https://openapi.naver.com/v1/search/news.json",
                                   headers=headers, params=params)
    except httpx.RequestError:
        raise Failure("network") from None
    if res.status_code in (401, 403):
        raise Failure("naver_auth")
    if res.status_code == 429:
        raise Failure("rate_limit")
    if res.status_code != 200:
        raise Failure("upstream")
    try:
        return parse_page(res.json(), keyword, display, mode == "legacy", start)
    except (ValueError, TypeError, AttributeError, KeyError, OverflowError):
        raise Failure("upstream") from None


async def load_page(ledger, key):
    try:
        page = await request_page(ledger, *key)
    except Failure as exc:
        if exc.code == "invalid_request":
            raise
        ledger.failures = min(8, ledger.failures + 1)
        ledger.error = exc.code
        ledger.retry = time.time() + min(300, 2 ** ledger.failures)
        raise
    else:
        ledger.last_success = datetime.now(timezone.utc).isoformat()
        ledger.error = None
        ledger.failures = ledger.retry = 0
        ledger.cache[key] = (time.time(), page)
        ledger.cache.move_to_end(key)
        if len(ledger.cache) > 256:
            ledger.cache.popitem(last=False)
        return page
    finally:
        ledger.pending.pop(key, None)


async def fetch_news(keyword, start=1, display=20, refresh=False):
    now = time.time()
    mode = policy(now)
    max_start, max_display = (181, 20) if mode == "new" else (1000, 100)
    if not 1 <= start <= max_start or not 1 <= display <= max_display:
        raise Failure("invalid_request")
    ledger = get_budget()
    key = (keyword, start, display, mode)
    cached = ledger.cache.get(key)
    if not refresh and cached and 0 <= now - cached[0] < TTL:
        return cached[1]
    if key not in ledger.pending:
        if len(ledger.pending) >= 64:
            raise Failure("rate_limit")
        if now < ledger.retry:
            raise Failure(ledger.error)
        ledger.pending[key] = asyncio.create_task(load_page(ledger, key))
    return await asyncio.shield(ledger.pending[key])
