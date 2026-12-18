import re


# Consume a whole token even when it is literal, so signs inside words and
# quoted phrases cannot start another filter.
_TOKEN = re.compile(r'([+-]?)(?:"([^"]*)"|([^\s"]+))(?=\s|$)|\S+')


def parse_search_terms(keyword: str) -> tuple[str, list[str], list[str]]:
    """Split the display term and local filters without changing the API query."""
    base, includes, excludes = [], [], []
    groups = {"": base, "+": includes, "-": excludes}
    for token in _TOKEN.finditer(keyword):
        operator, phrase, word = token.groups()
        if operator is None:
            base.append(token[0])
            continue
        term = (phrase if phrase is not None else word).strip()
        if term:
            groups[operator].append(term)
    return " ".join(base), includes, excludes


def filter_news_items(keyword: str, items: list) -> list:
    _, includes, excludes = parse_search_terms(keyword)
    if not includes and not excludes:
        return items

    filtered_items = []
    for item in items:
        title = getattr(item, "title", "")
        description = getattr(item, "description", "")
        search_text = f"{title} {description}".lower()

        if any(include.lower() not in search_text for include in includes):
            continue

        if any(exclude.lower() in search_text for exclude in excludes):
            continue

        filtered_items.append(item)

    return filtered_items
