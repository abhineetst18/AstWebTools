"""Fetch every Göteborg listing page and write a fresh fuel-price snapshot."""

import json
import logging
import math
import re
import statistics
import time
import unicodedata
from datetime import date, datetime, timedelta, timezone
from html.parser import HTMLParser
from pathlib import Path
from typing import Callable, Iterable
from urllib.parse import parse_qsl, unquote, urljoin, urlsplit
from urllib.request import Request, urlopen
from zoneinfo import ZoneInfo

LISTING_URL = "https://bensinpriser.nu/stationer/95/vastra-gotalands-lan/goteborg"
OUTPUT_PATH = Path("data/fuel-price.json")
SOURCE = "bensinpriser.nu"
COMMUNE = "goteborg"
TIME_ZONE = ZoneInfo("Europe/Stockholm")
USER_AGENT = "Mozilla/5.0 (compatible; GitHub Actions fuel-price-bot)"
REQUEST_TIMEOUT_SECONDS = 30
REQUEST_DELAY_SECONDS = 1
RETRIES = 2
MAX_PAGES = 20
MIN_LISTED_STATIONS = 50
MIN_FRESH_PRICES = 3
MIN_PRICE = 10.0
MAX_PRICE = 30.0

BRANDS = ("St1", "Ingo", "OKQ8", "Circle K", "Preem", "Tanka", "Qstar", "Övriga")
NO_MEMBERSHIP_BRANDS = frozenset(("St1", "Ingo"))
NO_MEMBERSHIP_INCL_PREEM_BRANDS = frozenset(("St1", "Ingo", "Preem"))


class PaginationError(ValueError):
    """Raised when listing pagination cannot be exhausted safely."""


class _StationRowParser(HTMLParser):
    """Collect station-row text only while inside ul.cp-list."""

    VOID_TAGS = frozenset(
        ("area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param", "source", "track", "wbr")
    )
    CAPTURE_CLASSES = (
        ("cp-title", "title"),
        ("cp-commune", "commune"),
        ("cp-addr", "address"),
        ("cp-date", "reportedDateText"),
        ("cp-price", "priceText"),
    )

    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self.stack: list[tuple[str, set[str]]] = []
        self.row: dict[str, object] | None = None
        self.row_depth: int | None = None
        self.captures: list[dict[str, object]] = []
        self.rows: list[dict[str, object]] = []

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        values = dict(attrs)
        classes = set((values.get("class") or "").split())
        depth = len(self.stack) + 1
        in_station_list = any(
            open_tag == "ul" and "cp-list" in open_classes
            for open_tag, open_classes in self.stack
        )

        if tag == "li" and "cp-row" in classes and in_station_list and self.row is None:
            self.row = {
                "title": None,
                "commune": None,
                "address": None,
                "reportedDateText": None,
                "priceText": None,
                "stationHref": None,
            }
            self.row_depth = depth

        if self.row is not None:
            for class_name, field in self.CAPTURE_CLASSES:
                if class_name == "cp-price" and not any(
                    open_tag == "div" and "cp-right" in open_classes
                    for open_tag, open_classes in self.stack
                ):
                    continue
                if class_name in classes and self.row[field] is None:
                    if not any(capture["field"] == field for capture in self.captures):
                        self.captures.append({"tag": tag, "depth": depth, "field": field, "text": []})
            title_link = "cp-title" in classes or any(
                capture["field"] == "title" for capture in self.captures
            )
            station_link = title_link or bool({"cp-row-tap", "cp-go"} & classes)
            if (
                tag == "a"
                and station_link
                and values.get("href")
                and self.row["stationHref"] is None
            ):
                self.row["stationHref"] = values["href"]

        if tag not in self.VOID_TAGS:
            self.stack.append((tag, classes))

    def handle_data(self, data: str) -> None:
        for capture in self.captures:
            capture["text"].append(data)

    def handle_endtag(self, tag: str) -> None:
        index = next(
            (position for position in range(len(self.stack) - 1, -1, -1) if self.stack[position][0] == tag),
            None,
        )
        if index is None:
            return
        closing_depth = index + 1

        for capture in self.captures[:]:
            if capture["tag"] == tag and capture["depth"] == closing_depth:
                if self.row is not None:
                    self.row[capture["field"]] = " ".join("".join(capture["text"]).split())
                self.captures.remove(capture)

        if self.row is not None and tag == "li" and self.row_depth == closing_depth:
            self.rows.append(self.row)
            self.row = None
            self.row_depth = None
            self.captures.clear()

        del self.stack[index:]


class _AnchorParser(HTMLParser):
    """Collect href attributes without retaining page text or markup."""

    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self.hrefs: list[str] = []

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        if tag != "a":
            return
        href = dict(attrs).get("href")
        if href:
            self.hrefs.append(href)


def _clean_text(value: object) -> str:
    return " ".join(str(value or "").split())


def _brand_from_title(title: str) -> str:
    normalized = _clean_text(title)
    folded = normalized.casefold()
    for brand in sorted(BRANDS, key=len, reverse=True):
        prefix = brand.casefold()
        if folded.startswith(prefix):
            remainder = normalized[len(brand):]
            if not remainder or not remainder[0].isalnum():
                return brand
    return re.split(r"\s+", normalized, maxsplit=1)[0].strip(":-,") if normalized else "Unknown"


def _parse_price(text: str) -> float | None:
    match = re.search(r"(?<!\d)(\d+(?:[,.]\d{2}))(?!\d)", text)
    if not match:
        return None
    price = float(match.group(1).replace(",", "."))
    return None if price == 0 else price


def _parse_reported_date(text: str) -> str | None:
    match = re.search(r"\b\d{2}/\d{2}-\d{2}\b", text)
    if not match:
        return None
    try:
        return datetime.strptime(match.group(0), "%d/%m-%y").date().isoformat()
    except ValueError:
        return None


def _normalized_station_key(station_href: str | None, brand: str, address: str) -> str:
    if station_href:
        path = unquote(urlsplit(station_href).path)
        parts = [part.casefold() for part in path.split("/") if part]
        if parts:
            return "url:/" + "/".join(parts)
    normalized_brand = " ".join(unicodedata.normalize("NFKC", brand).casefold().split())
    normalized_address = " ".join(unicodedata.normalize("NFKC", address).casefold().split())
    return f"fallback:{normalized_brand}|{normalized_address}"


def parse_station_rows(html: str) -> list[dict[str, object]]:
    """Extract station records only from li.cp-row elements inside ul.cp-list."""
    parser = _StationRowParser()
    parser.feed(html)
    parser.close()

    records: list[dict[str, object]] = []
    for row in parser.rows:
        title = _clean_text(row["title"])
        brand = _brand_from_title(title)
        commune = _clean_text(row["commune"])
        address = _clean_text(row["address"])
        station_href = row["stationHref"] if isinstance(row["stationHref"], str) else None
        records.append(
            {
                "title": title,
                "brand": brand,
                "commune": commune,
                "address": address,
                "price": _parse_price(_clean_text(row["priceText"])),
                "reportedDate": _parse_reported_date(_clean_text(row["reportedDateText"])),
                "stationKey": _normalized_station_key(station_href, brand, address),
            }
        )
    return records


def pagination_pages(
    html: str,
    current_url: str = LISTING_URL,
    listing_url: str = LISTING_URL,
) -> list[tuple[int, str]]:
    """Return unique (page number, canonical URL) pairs from listing pagination links."""
    parser = _AnchorParser()
    parser.feed(html)
    parser.close()

    base = urlsplit(listing_url)
    base_path = base.path.rstrip("/")
    page_pattern = re.compile(rf"^{re.escape(base_path)}(?:/([0-9]+))?/?$")
    pages: dict[int, str] = {}
    for href in parser.hrefs:
        href_parts = urlsplit(href)
        candidate = urlsplit(urljoin(current_url, href))
        if candidate.scheme.casefold() != base.scheme.casefold():
            continue
        if candidate.netloc.casefold() != base.netloc.casefold():
            continue
        match = page_pattern.fullmatch(candidate.path)
        if not match:
            continue
        path_number = int(match.group(1)) if match.group(1) else None
        query_pages = [
            value
            for key, value in parse_qsl(candidate.query, keep_blank_values=True)
            if key == "page"
        ]
        if len(query_pages) > 1:
            raise PaginationError("Pagination link has multiple page query parameters")

        query_number = None
        if query_pages:
            query_value = query_pages[0]
            if not re.fullmatch(r"[0-9]+", query_value):
                raise PaginationError("Pagination link has a non-numeric page query parameter")
            try:
                query_number = int(query_value)
            except ValueError as error:
                raise PaginationError("Pagination link has an invalid page query parameter") from error
            if query_number < 1:
                raise PaginationError("Pagination link has an invalid page query parameter")

        # A query-only link inherits the current URL's path; its page parameter
        # is authoritative rather than conflicting with that inherited suffix.
        if query_pages and not href_parts.path:
            path_number = None

        if (
            path_number is not None
            and query_number is not None
            and path_number != query_number
        ):
            raise PaginationError("Pagination link has conflicting path and query pages")

        number = (
            query_number
            if query_number is not None
            else (path_number if path_number is not None else 1)
        )
        if number == 0:
            continue
        url = listing_url.rstrip("/") if number == 1 else f"{base.scheme}://{base.netloc}{base_path}/{number}"
        pages[number] = url
    return sorted(pages.items())


def fetch_listing_page(url: str, timeout: int = REQUEST_TIMEOUT_SECONDS) -> str:
    """Fetch one listing page with the same headers as the former workflow curl."""
    request = Request(url, headers={"User-Agent": USER_AGENT, "Accept": "text/html"})
    with urlopen(request, timeout=timeout) as response:
        return response.read().decode("utf-8")


def fetch_all_pages(
    fetcher: Callable[[str], str] | None = None,
    *,
    start_url: str = LISTING_URL,
    max_pages: int = MAX_PAGES,
    retries: int = RETRIES,
    delay: float = REQUEST_DELAY_SECONDS,
    sleeper: Callable[[float], None] = time.sleep,
) -> tuple[dict[int, str], int]:
    """Fetch listing pages recursively from pagination links, with bounded retries."""
    if max_pages < 1:
        raise ValueError("max_pages must be at least one")
    if retries < 0:
        raise ValueError("retries must not be negative")
    fetch = fetcher or fetch_listing_page

    discovered = {1: start_url.rstrip("/")}
    pending = [1]
    pages: dict[int, str] = {}
    requests_started = 0

    while pending:
        page_number = pending.pop(0)
        if page_number in pages:
            continue
        page_url = discovered[page_number]
        html = None
        for attempt in range(retries + 1):
            if requests_started:
                sleeper(delay)
            requests_started += 1
            try:
                html = fetch(page_url)
                break
            except Exception as error:
                if attempt == retries:
                    raise PaginationError(
                        f"Pagination incomplete: page {page_number} failed after {retries + 1} attempts"
                    ) from error
                logging.warning(
                    "Listing page %s request failed; retry %s of %s",
                    page_number,
                    attempt + 1,
                    retries,
                )

        if not isinstance(html, str):
            raise PaginationError(f"Pagination incomplete: page {page_number} returned no HTML")
        pages[page_number] = html

        for linked_number, linked_url in pagination_pages(html, page_url, start_url):
            if linked_number > max_pages:
                raise PaginationError(
                    f"Pagination exceeds the {max_pages}-page limit at page {linked_number}"
                )
            if linked_number not in discovered:
                if len(discovered) >= max_pages:
                    raise PaginationError(f"Pagination exceeds the {max_pages}-page limit")
                discovered[linked_number] = linked_url
            if linked_number not in pages and linked_number not in pending:
                pending.append(linked_number)

    if len(pages) < len(discovered):
        raise PaginationError(
            f"Pagination incomplete: fetched {len(pages)} of {len(discovered)} discovered pages"
        )
    return pages, len(discovered)


def _record_date(record: dict[str, object]) -> date | None:
    value = record.get("reportedDate")
    if isinstance(value, datetime):
        return value.date()
    if isinstance(value, date):
        return value
    if isinstance(value, str):
        try:
            parsed = date.fromisoformat(value)
        except ValueError:
            return None
        return parsed if parsed.isoformat() == value else None
    return None


def dedupe_stations(stations: Iterable[dict[str, object]]) -> list[dict[str, object]]:
    """Deduplicate station rows by key, retaining the newest dated report."""
    unique: dict[str, dict[str, object]] = {}
    for station in stations:
        record = dict(station)
        brand = _clean_text(record.get("brand"))
        address = _clean_text(record.get("address"))
        key = _clean_text(record.get("stationKey")) or _normalized_station_key(None, brand, address)
        record["stationKey"] = key
        previous = unique.get(key)
        if previous is None:
            unique[key] = record
            continue

        current_date = _record_date(record)
        previous_date = _record_date(previous)
        if current_date is not None and (previous_date is None or current_date > previous_date):
            unique[key] = record
        elif current_date == previous_date and previous.get("price") is None and record.get("price") is not None:
            unique[key] = record
    return list(unique.values())


def fresh_priced_stations(
    stations: Iterable[dict[str, object]],
    today: date,
) -> list[dict[str, object]]:
    """Select priced reports dated today or yesterday in Europe/Stockholm."""
    if isinstance(today, datetime) or not isinstance(today, date):
        raise ValueError("today must be a date")
    earliest = today - timedelta(days=1)
    fresh: list[dict[str, object]] = []
    for station in stations:
        price = station.get("price")
        if type(price) not in (int, float) or not math.isfinite(float(price)) or price <= 0:
            continue
        reported_date = _record_date(station)
        if reported_date is not None and earliest <= reported_date <= today:
            fresh.append(station)
    return fresh


def _cheapest_record(
    stations: Iterable[dict[str, object]],
    eligible_brands: frozenset[str],
) -> dict[str, object] | None:
    candidates = [station for station in stations if station.get("brand") in eligible_brands]
    if not candidates:
        return None
    brand_order = {brand: index for index, brand in enumerate(BRANDS)}
    station = min(
        candidates,
        key=lambda item: (
            float(item["price"]),
            brand_order.get(str(item.get("brand")), len(brand_order)),
            _clean_text(item.get("address")).casefold(),
            _clean_text(item.get("stationKey")),
        ),
    )
    return {
        "price": station["price"],
        "brand": station["brand"],
        "station": station["address"],
        "reportedDate": station["reportedDate"],
    }


def _updated_at_text(updated_at: datetime | None) -> str:
    value = updated_at or datetime.now(timezone.utc)
    if value.tzinfo is None or value.utcoffset() is None:
        raise ValueError("updated_at must include a timezone")
    return value.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def summarize_prices(
    stations: Iterable[dict[str, object]],
    *,
    pages_fetched: int = 1,
    pages_discovered: int = 1,
    today: date | None = None,
    updated_at: datetime | None = None,
) -> dict[str, object]:
    """Validate a complete listing set and summarize only fresh priced stations."""
    if pages_fetched < pages_discovered:
        raise PaginationError(
            f"Pagination incomplete: fetched {pages_fetched} of {pages_discovered} discovered pages"
        )

    current_day = today or datetime.now(TIME_ZONE).date()
    unique = dedupe_stations(stations)
    if len(unique) < MIN_LISTED_STATIONS:
        raise ValueError(
            f"Too few unique listed stations: found {len(unique)}, need at least {MIN_LISTED_STATIONS}"
        )

    fresh = fresh_priced_stations(unique, current_day)
    if len(fresh) < MIN_FRESH_PRICES:
        raise ValueError(
            f"Too few fresh priced stations: found {len(fresh)}, need at least {MIN_FRESH_PRICES}"
        )
    prices = [float(station["price"]) for station in fresh]
    outside_range = [price for price in prices if not MIN_PRICE <= price <= MAX_PRICE]
    if outside_range:
        raise ValueError(
            f"Fresh station price outside {MIN_PRICE:.0f}–{MAX_PRICE:.0f} SEK/l sanity range"
        )
    if len(set(prices)) == 1:
        logging.warning("All fresh station prices are identical; accepting the listing as reported")

    by_brand: dict[str, list[float]] = {}
    for station in fresh:
        by_brand.setdefault(str(station["brand"]), []).append(float(station["price"]))
    brand_stats = {
        brand: {
            "count": len(brand_prices),
            "min": min(brand_prices),
            "median": statistics.median(brand_prices),
            "max": max(brand_prices),
        }
        for brand, brand_prices in sorted(
            by_brand.items(),
            key=lambda item: (BRANDS.index(item[0]) if item[0] in BRANDS else len(BRANDS), item[0].casefold()),
        )
    }
    used_dates = [_record_date(station) for station in fresh]
    oldest_report = min(report_date for report_date in used_dates if report_date is not None)

    return {
        "median": statistics.median(prices),
        "cheapest": min(prices),
        "mostExpensive": max(prices),
        "average": round(statistics.mean(prices), 2),
        "stationCount": len(fresh),
        "updatedAt": _updated_at_text(updated_at),
        "source": SOURCE,
        "commune": COMMUNE,
        "cheapestNoMembership": _cheapest_record(fresh, NO_MEMBERSHIP_BRANDS),
        "cheapestNoMembershipInclPreem": _cheapest_record(fresh, NO_MEMBERSHIP_INCL_PREEM_BRANDS),
        "brandStats": brand_stats,
        "listedStations": len(unique),
        "pagesFetched": pages_fetched,
        "oldestReportUsed": oldest_report.isoformat(),
    }


def update_snapshot(
    *,
    fetcher: Callable[[str], str] | None = None,
    output_path: Path = OUTPUT_PATH,
    start_url: str = LISTING_URL,
    max_pages: int = MAX_PAGES,
    retries: int = RETRIES,
    delay: float = REQUEST_DELAY_SECONDS,
    sleeper: Callable[[float], None] = time.sleep,
    today: date | None = None,
    updated_at: datetime | None = None,
) -> dict[str, object]:
    """Fetch, validate, and write a snapshot only after all checks pass."""
    pages, pages_discovered = fetch_all_pages(
        fetcher,
        start_url=start_url,
        max_pages=max_pages,
        retries=retries,
        delay=delay,
        sleeper=sleeper,
    )
    stations: list[dict[str, object]] = []
    for page_number in sorted(pages):
        stations.extend(parse_station_rows(pages[page_number]))
    result = summarize_prices(
        stations,
        pages_fetched=len(pages),
        pages_discovered=pages_discovered,
        today=today,
        updated_at=updated_at,
    )

    destination = Path(output_path)
    destination.parent.mkdir(parents=True, exist_ok=True)
    destination.write_text(
        json.dumps(result, indent=2, ensure_ascii=False, allow_nan=False) + "\n",
        encoding="utf-8",
    )
    logging.info(
        "Updated prices from %s fresh stations across %s pages; median %s SEK/l",
        result["stationCount"],
        result["pagesFetched"],
        result["median"],
    )
    return result


def main() -> int:
    try:
        update_snapshot()
    except Exception as error:
        logging.error("Fuel price update failed: %s", error)
        return 1
    return 0


if __name__ == "__main__":
    logging.basicConfig(level=logging.INFO)
    raise SystemExit(main())
