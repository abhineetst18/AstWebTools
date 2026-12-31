"""Offline tests: sanitized saved page one plus synthetic continuation fixtures."""

import json
import tempfile
import unittest
from datetime import date, datetime, timezone
from pathlib import Path
from urllib.parse import urlsplit

from scripts.update_fuel_price import (
    LISTING_URL,
    PaginationError,
    dedupe_stations,
    fetch_all_pages,
    fresh_priced_stations,
    pagination_pages,
    parse_station_rows,
    summarize_prices,
    update_snapshot,
)

FIXTURES = Path(__file__).parent / "fixtures"
TODAY = date(2026, 12, 31)
FIXED_NOW = datetime(2026, 12, 31, 17, 5, tzinfo=timezone.utc)


def make_station(
    index: int,
    *,
    brand: str = "St1",
    address: str | None = None,
    price: float | None = None,
    reported_date: str | None = "2026-12-31",
    station_key: str | None = None,
) -> dict[str, object]:
    return {
        "title": f"{brand} Göteborg",
        "brand": brand,
        "commune": "Göteborg",
        "address": address or f"Fixturegatan {index}",
        "price": price,
        "reportedDate": reported_date,
        "stationKey": station_key or f"fixture:{index}",
    }


def pad_stations(
    stations: list[dict[str, object]],
    total: int = 50,
) -> list[dict[str, object]]:
    return stations + [
        make_station(1000 + offset, price=None)
        for offset in range(total - len(stations))
    ]


def make_listing_page(
    station_indexes: range,
    *,
    prices: dict[int, str] | None = None,
    pagination_links: str = "",
) -> str:
    prices = prices or {}
    rows = []
    for index in station_indexes:
        price = prices.get(index)
        price_markup = (
            f'<div class="cp-right"><div class="cp-price">{price}<small>kr</small></div></div>'
            if price is not None
            else ""
        )
        rows.append(
            f'<li class="cp-row"><a class="cp-title" href="/station/{index}">St1 Göteborg</a>'
            f'<div class="cp-addr">Address {index}</div>'
            f'<div class="cp-date">31/12-26</div>{price_markup}</li>'
        )
    return f'<ul class="cp-list">{"".join(rows)}</ul>{pagination_links}'


class FuelPriceTest(unittest.TestCase):
    def test_extracts_station_fields_and_omits_reporter(self) -> None:
        html = (FIXTURES / "goteborg-page1.html").read_text(encoding="utf-8")
        stations = parse_station_rows(html)

        self.assertEqual(len(stations), 14)
        first = stations[0]
        self.assertEqual(first["title"], "St1 Göteborg")
        self.assertEqual(first["brand"], "St1")
        self.assertEqual(first["commune"], "Göteborg")
        self.assertEqual(first["address"], "Tideräkningsgatan 9 / Kortedala")
        self.assertEqual(first["price"], 17.71)
        self.assertEqual(first["reportedDate"], "2026-12-31")
        self.assertTrue(str(first["stationKey"]).endswith("tiderakningsgatan-9-kortedala"))
        self.assertNotIn("reporter", first)

    def test_rows_outside_cp_list_are_ignored(self) -> None:
        html = """
          <ul class="other-list">
            <li class="cp-row"><div class="cp-title">Preem Outside</div></li>
          </ul>
          <div class="cp-row"><div class="cp-title">Ingo Outside</div></div>
          <ul class="cp-list">
            <li class="cp-row">
              <a class="cp-row-tap" href="/stationer/95/inside-station"></a>
              <div class="cp-meta-who"><a href="/users/anonymous">anonym</a></div>
              <div class="cp-title">Qstar Göteborg</div>
              <div class="cp-addr">Insidegatan 1</div>
              <div class="cp-date">31/12-26</div>
              <div class="cp-price">99,99<small>kr</small></div>
              <div class="cp-right"><div class="cp-price">17,80<small>kr</small></div></div>
            </li>
          </ul>
        """

        stations = parse_station_rows(html)
        self.assertEqual(len(stations), 1)
        self.assertEqual(stations[0]["brand"], "Qstar")
        self.assertEqual(stations[0]["address"], "Insidegatan 1")
        self.assertEqual(stations[0]["price"], 17.8)
        self.assertTrue(str(stations[0]["stationKey"]).endswith("inside-station"))

    def test_zero_and_missing_prices_are_not_used(self) -> None:
        html = """
          <ul class="cp-list">
            <li class="cp-row"><div class="cp-title">St1 Göteborg</div>
              <div class="cp-addr">Zero 1</div><div class="cp-date">31/12-26</div>
              <div class="cp-right"><div class="cp-price">0,00<small>kr</small></div></div>
            </li>
            <li class="cp-row"><div class="cp-title">Ingo Göteborg</div>
              <div class="cp-addr">Missing 1</div><div class="cp-date">31/12-26</div>
              <div class="cp-right"></div>
            </li>
            <li class="cp-row"><div class="cp-title">Preem Göteborg</div>
              <div class="cp-addr">Reported 1</div><div class="cp-date">31/12-26</div>
              <div class="cp-right"><div class="cp-price">17,80<small>kr</small></div></div>
            </li>
          </ul>
        """
        stations = parse_station_rows(html)

        self.assertEqual([station["price"] for station in stations], [None, None, 17.8])
        self.assertEqual(len(fresh_priced_stations(stations, TODAY)), 1)
        self.assertEqual(stations[0]["stationKey"], "fallback:st1|zero 1")

    def test_empty_html_and_invalid_report_date_are_safe(self) -> None:
        self.assertEqual(parse_station_rows(""), [])
        invalid_date = """
          <ul class="cp-list"><li class="cp-row">
            <div class="cp-title">St1 Göteborg</div>
            <div class="cp-addr">Invalid date 1</div>
            <div class="cp-date">31/02-26</div>
            <div class="cp-right"><div class="cp-price">17,80<small>kr</small></div></div>
          </li></ul>
        """
        stations = parse_station_rows(invalid_date)

        self.assertEqual(len(stations), 1)
        self.assertIsNone(stations[0]["reportedDate"])
        self.assertEqual(fresh_priced_stations(stations, TODAY), [])

    def test_pagination_discovery_uses_numbered_listing_links(self) -> None:
        html = (FIXTURES / "goteborg-page1.html").read_text(encoding="utf-8")
        pages = pagination_pages(html)

        self.assertEqual(
            pages,
            [
                (1, LISTING_URL),
                (2, f"{LISTING_URL}/2"),
                (3, f"{LISTING_URL}/3"),
                (4, f"{LISTING_URL}/4"),
            ],
        )

    def test_query_and_path_pagination_aliases_deduplicate_and_fetch_canonical_url(self) -> None:
        html = (
            '<a href="?page=1">1 query</a>'
            f'<a href="{LISTING_URL}/">1 path</a>'
            '<a href="?page=2">2 query</a>'
            f'<a href="{LISTING_URL}/2">2 path</a>'
            '<a href="/station/99?page=unsupported">station, not pagination</a>'
        )
        calls: list[str] = []

        def fixture_fetcher(url: str) -> str:
            calls.append(url)
            return html if url == LISTING_URL else ""

        pages, pages_discovered = fetch_all_pages(
            fixture_fetcher,
            retries=0,
            delay=0,
            sleeper=lambda _delay: None,
        )

        self.assertEqual(calls, [LISTING_URL, f"{LISTING_URL}/2"])
        self.assertEqual(sorted(pages), [1, 2])
        self.assertEqual(pages_discovered, 2)

    def test_query_page_twenty_is_accepted_at_the_page_cap(self) -> None:
        page1 = '<a href="?page=20">20</a>'
        calls: list[str] = []

        def fixture_fetcher(url: str) -> str:
            calls.append(url)
            return page1 if url == LISTING_URL else ""

        pages, pages_discovered = fetch_all_pages(
            fixture_fetcher,
            retries=0,
            delay=0,
            sleeper=lambda _delay: None,
        )

        self.assertEqual(calls, [LISTING_URL, f"{LISTING_URL}/20"])
        self.assertEqual(sorted(pages), [1, 20])
        self.assertEqual(pages_discovered, 2)

    def test_query_only_page_two_is_fetched_counted_and_written(self) -> None:
        page1 = make_listing_page(
            range(50),
            prices={0: "17,71", 1: "17,72", 2: "17,73"},
            pagination_links='<nav><a href="?page=2">2</a></nav>',
        )
        page2 = make_listing_page(
            range(50, 51),
            prices={50: "17,74"},
            pagination_links='<nav><a href="?page=1">1</a></nav>',
        )
        calls: list[str] = []

        def fixture_fetcher(url: str) -> str:
            calls.append(url)
            if url == LISTING_URL:
                return page1
            if url == f"{LISTING_URL}/2":
                return page2
            raise AssertionError(f"Unexpected fixture URL: {url}")

        with tempfile.TemporaryDirectory() as directory:
            output = Path(directory) / "fuel-price.json"
            result = update_snapshot(
                fetcher=fixture_fetcher,
                output_path=output,
                retries=0,
                delay=0,
                sleeper=lambda _delay: None,
                today=TODAY,
                updated_at=FIXED_NOW,
            )
            written = json.loads(output.read_text(encoding="utf-8"))

        self.assertEqual(calls, [LISTING_URL, f"{LISTING_URL}/2"])
        self.assertEqual(result["pagesFetched"], 2)
        self.assertEqual(result["listedStations"], 51)
        self.assertEqual(result["stationCount"], 4)
        self.assertEqual(written, result)

    def test_conflicting_path_and_query_pages_fail_before_writing(self) -> None:
        page1 = f'<nav><a href="{LISTING_URL}/2?page=3">3</a></nav>'
        calls: list[str] = []

        with tempfile.TemporaryDirectory() as directory:
            output = Path(directory) / "fuel-price.json"
            output.write_text("sentinel\n", encoding="utf-8")

            with self.assertRaisesRegex(PaginationError, "conflicting path and query"):
                update_snapshot(
                    fetcher=lambda url: calls.append(url) or page1,
                    output_path=output,
                    retries=0,
                    delay=0,
                    sleeper=lambda _delay: None,
                    today=TODAY,
                    updated_at=FIXED_NOW,
                )

            self.assertEqual(output.read_text(encoding="utf-8"), "sentinel\n")

        self.assertEqual(calls, [LISTING_URL])

    def test_invalid_query_pages_fail_closed_before_writing(self) -> None:
        for href, error_text in (
            ("?page=next", "non-numeric page query"),
            ("?page=", "non-numeric page query"),
            ("?page=0", "invalid page query"),
            ("?page=2&page=3", "multiple page query"),
        ):
            with self.subTest(href=href):
                page1 = f'<nav><a href="{href}">next</a></nav>'
                calls: list[str] = []

                with tempfile.TemporaryDirectory() as directory:
                    output = Path(directory) / "fuel-price.json"
                    output.write_text("sentinel\n", encoding="utf-8")

                    with self.assertRaisesRegex(PaginationError, error_text):
                        update_snapshot(
                            fetcher=lambda url: calls.append(url) or page1,
                            output_path=output,
                            retries=0,
                            delay=0,
                            sleeper=lambda _delay: None,
                            today=TODAY,
                            updated_at=FIXED_NOW,
                        )

                    self.assertEqual(output.read_text(encoding="utf-8"), "sentinel\n")

                self.assertEqual(calls, [LISTING_URL])

    def test_deduplicates_station_by_newest_report(self) -> None:
        older = make_station(1, price=17.50, reported_date="2026-12-29", station_key="same")
        newer = make_station(1, price=17.71, reported_date="2026-12-31", station_key="same")

        result = dedupe_stations([older, newer])

        self.assertEqual(len(result), 1)
        self.assertEqual(result[0]["reportedDate"], "2026-12-31")
        self.assertEqual(result[0]["price"], 17.71)

    def test_freshness_uses_injected_stockholm_calendar_date(self) -> None:
        stations = [
            make_station(1, price=17.71, reported_date="2026-12-31"),
            make_station(2, price=17.72, reported_date="2026-12-30"),
            make_station(3, price=17.73, reported_date="2026-12-29"),
            make_station(4, price=17.74, reported_date="2027-01-01"),
        ]

        fresh = fresh_priced_stations(stations, TODAY)

        self.assertEqual([station["price"] for station in fresh], [17.71, 17.72])

    def test_stats_ties_membership_variants_and_compatibility_fields(self) -> None:
        stations = pad_stations(
            [
                make_station(1, brand="Ingo", address="B-address", price=17.71),
                make_station(2, brand="St1", address="Z-address", price=17.71),
                make_station(3, brand="St1", address="A-address", price=17.71),
                make_station(4, brand="Preem", address="Preem-address", price=17.70),
                make_station(5, brand="Circle K", address="Circle-address", price=17.90),
            ]
        )

        result = summarize_prices(
            stations,
            pages_fetched=8,
            pages_discovered=8,
            today=TODAY,
            updated_at=FIXED_NOW,
        )

        self.assertEqual(result["stationCount"], 5)
        self.assertEqual(result["median"], 17.71)
        self.assertEqual(result["cheapest"], 17.70)
        self.assertEqual(result["mostExpensive"], 17.90)
        self.assertEqual(result["average"], 17.75)
        self.assertEqual(result["updatedAt"], "2026-12-31T17:05:00Z")
        self.assertEqual(result["source"], "bensinpriser.nu")
        self.assertEqual(result["commune"], "goteborg")
        self.assertEqual(result["oldestReportUsed"], "2026-12-31")
        self.assertEqual(result["cheapestNoMembership"], {
            "price": 17.71,
            "brand": "St1",
            "station": "A-address",
            "reportedDate": "2026-12-31",
        })
        self.assertEqual(result["cheapestNoMembershipInclPreem"], {
            "price": 17.70,
            "brand": "Preem",
            "station": "Preem-address",
            "reportedDate": "2026-12-31",
        })
        self.assertEqual(result["brandStats"]["St1"], {
            "count": 2,
            "min": 17.71,
            "median": 17.71,
            "max": 17.71,
        })
        self.assertEqual(result["listedStations"], 50)
        self.assertEqual(result["pagesFetched"], 8)

    def test_membership_fields_are_null_when_no_eligible_brand_is_fresh(self) -> None:
        stations = pad_stations(
            [
                make_station(1, brand="Circle K", price=17.71),
                make_station(2, brand="OKQ8", price=17.72),
                make_station(3, brand="Tanka", price=17.73),
            ]
        )
        result = summarize_prices(stations, today=TODAY, updated_at=FIXED_NOW)

        self.assertIsNone(result["cheapestNoMembership"])
        self.assertIsNone(result["cheapestNoMembershipInclPreem"])

    def test_each_sanity_check_rejects_bad_input_and_accepts_boundaries(self) -> None:
        enough = pad_stations([
            make_station(1, price=17.71),
            make_station(2, price=17.72),
            make_station(3, price=17.73),
        ])
        with self.assertRaisesRegex(PaginationError, "Pagination incomplete"):
            summarize_prices(
                enough,
                pages_fetched=1,
                pages_discovered=2,
                today=TODAY,
                updated_at=FIXED_NOW,
            )

        with self.assertRaisesRegex(ValueError, "Too few unique listed stations"):
            summarize_prices(
                enough[:49],
                pages_fetched=2,
                pages_discovered=2,
                today=TODAY,
                updated_at=FIXED_NOW,
            )

        too_few_fresh = pad_stations([
            make_station(1, price=17.71),
            make_station(2, price=17.72),
        ])
        with self.assertRaisesRegex(ValueError, "Too few fresh priced stations"):
            summarize_prices(
                too_few_fresh,
                pages_fetched=2,
                pages_discovered=2,
                today=TODAY,
                updated_at=FIXED_NOW,
            )

        for out_of_range in (9.99, 30.01):
            with self.subTest(out_of_range=out_of_range), self.assertRaisesRegex(
                ValueError, "outside 10–30 SEK/l"
            ):
                summarize_prices(
                    pad_stations([
                        make_station(1, price=17.71),
                        make_station(2, price=17.72),
                        make_station(3, price=out_of_range),
                    ]),
                    pages_fetched=2,
                    pages_discovered=2,
                    today=TODAY,
                    updated_at=FIXED_NOW,
                )

        boundary_result = summarize_prices(
            pad_stations([
                make_station(1, price=10.00),
                make_station(2, price=20.00),
                make_station(3, price=30.00),
            ]),
            pages_fetched=2,
            pages_discovered=2,
            today=TODAY,
            updated_at=FIXED_NOW,
        )
        self.assertEqual(boundary_result["cheapest"], 10.0)
        self.assertEqual(boundary_result["mostExpensive"], 30.0)

    def test_identical_prices_are_accepted(self) -> None:
        stations = pad_stations([
            make_station(1, price=17.71),
            make_station(2, price=17.71),
            make_station(3, price=17.71),
        ])

        with self.assertLogs(level="WARNING") as captured:
            result = summarize_prices(stations, today=TODAY, updated_at=FIXED_NOW)

        self.assertEqual(result["stationCount"], 3)
        self.assertEqual(result["median"], 17.71)
        self.assertIn("accepting the listing", captured.output[0])

    def test_page_fetch_failure_does_not_write_snapshot(self) -> None:
        page1 = (FIXTURES / "goteborg-page1.html").read_text(encoding="utf-8")
        calls: list[str] = []

        def fail_page_two(url: str) -> str:
            calls.append(url)
            if url.endswith("/2"):
                raise OSError("fixture-only failure")
            return page1

        with tempfile.TemporaryDirectory() as directory:
            output = Path(directory) / "fuel-price.json"
            output.write_text("sentinel\n", encoding="utf-8")
            with self.assertRaisesRegex(PaginationError, "Pagination incomplete"):
                update_snapshot(
                    fetcher=fail_page_two,
                    output_path=output,
                    retries=2,
                    delay=0,
                    sleeper=lambda _delay: None,
                    today=TODAY,
                    updated_at=FIXED_NOW,
                )
            self.assertEqual(output.read_text(encoding="utf-8"), "sentinel\n")
        self.assertEqual(calls.count(f"{LISTING_URL}/2"), 3)

    def test_station_count_failure_does_not_replace_snapshot(self) -> None:
        page1 = (FIXTURES / "goteborg-page1.html").read_text(encoding="utf-8")

        with tempfile.TemporaryDirectory() as directory:
            output = Path(directory) / "fuel-price.json"
            output.write_text("sentinel\n", encoding="utf-8")
            with self.assertRaisesRegex(ValueError, "Too few unique listed stations"):
                update_snapshot(
                    fetcher=lambda _url: page1,
                    output_path=output,
                    retries=0,
                    delay=0,
                    sleeper=lambda _delay: None,
                    today=TODAY,
                    updated_at=FIXED_NOW,
                )
            self.assertEqual(output.read_text(encoding="utf-8"), "sentinel\n")

    def test_page_one_only_regression_fails_instead_of_publishing_flat_stats(self) -> None:
        page1 = (FIXTURES / "goteborg-page1.html").read_text(encoding="utf-8")
        flat_page1 = page1.replace("17,77", "17,71")

        def page_one_only(url: str) -> str:
            if url.endswith("/2"):
                raise OSError("no later pages in this regression fixture")
            return flat_page1

        with tempfile.TemporaryDirectory() as directory:
            output = Path(directory) / "fuel-price.json"
            with self.assertRaisesRegex(PaginationError, "Pagination incomplete"):
                update_snapshot(
                    fetcher=page_one_only,
                    output_path=output,
                    retries=0,
                    delay=0,
                    sleeper=lambda _delay: None,
                    today=TODAY,
                    updated_at=FIXED_NOW,
                )
            self.assertFalse(output.exists())

    def test_page_cap_fails_when_linked_page_exceeds_limit(self) -> None:
        overflow_page = (
            '<nav class="pagination"><a class="page-link" '
            f'href="{LISTING_URL}/21">21</a></nav>'
        )
        with self.assertRaisesRegex(PaginationError, "20-page limit at page 21"):
            fetch_all_pages(
                lambda _url: overflow_page,
                max_pages=20,
                retries=0,
                delay=0,
                sleeper=lambda _delay: None,
            )

    def test_query_page_twenty_one_fails_before_writing_snapshot(self) -> None:
        page1 = '<nav class="pagination"><a class="page-link" href="?page=21">21</a></nav>'
        calls: list[str] = []

        with tempfile.TemporaryDirectory() as directory:
            output = Path(directory) / "fuel-price.json"
            output.write_text("sentinel\n", encoding="utf-8")

            with self.assertRaisesRegex(PaginationError, "20-page limit at page 21"):
                update_snapshot(
                    fetcher=lambda url: calls.append(url) or page1,
                    output_path=output,
                    retries=0,
                    delay=0,
                    sleeper=lambda _delay: None,
                    today=TODAY,
                    updated_at=FIXED_NOW,
                )

            self.assertEqual(output.read_text(encoding="utf-8"), "sentinel\n")

        self.assertEqual(calls, [LISTING_URL])

    def test_offline_end_to_end_fetches_all_fixture_pages_and_writes_json(self) -> None:
        fixture_pages = {
            number: (FIXTURES / f"goteborg-page{number}.html").read_text(encoding="utf-8")
            for number in range(1, 9)
        }
        fetched_numbers: list[int] = []

        def fixture_fetcher(url: str) -> str:
            last_segment = urlsplit(url).path.rstrip("/").rsplit("/", 1)[-1]
            number = int(last_segment) if last_segment.isdigit() else 1
            fetched_numbers.append(number)
            return fixture_pages[number]

        with tempfile.TemporaryDirectory() as directory:
            output = Path(directory) / "fuel-price.json"
            result = update_snapshot(
                fetcher=fixture_fetcher,
                output_path=output,
                retries=0,
                delay=0,
                sleeper=lambda _delay: None,
                today=TODAY,
                updated_at=FIXED_NOW,
            )
            written = json.loads(output.read_text(encoding="utf-8"))

        self.assertEqual(set(fetched_numbers), set(range(1, 9)))
        self.assertEqual(result, written)
        self.assertEqual(result["pagesFetched"], 8)
        self.assertEqual(result["listedStations"], 55)
        self.assertEqual(result["stationCount"], 17)
        self.assertEqual(result["median"], 17.77)
        self.assertEqual(result["cheapest"], 17.71)
        self.assertEqual(result["mostExpensive"], 17.94)
        self.assertEqual(result["cheapestNoMembership"]["price"], 17.71)
        self.assertEqual(result["cheapestNoMembership"]["brand"], "St1")
        for field in (
            "median",
            "cheapest",
            "mostExpensive",
            "average",
            "stationCount",
            "updatedAt",
            "source",
            "commune",
        ):
            self.assertIn(field, result)


if __name__ == "__main__":
    unittest.main()
