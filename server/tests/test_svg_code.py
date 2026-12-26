from __future__ import annotations

import re
from pathlib import Path

import pytest

from osmo_server.agent.svg_code import (
    ANIMATIONS_MAX,
    CHARS_MAX,
    DEPTH_MAX,
    ELEMENTS_MAX,
    FILTERED_MAX,
    POINTS_MAX,
    check_svg,
)

DOT = '<circle cx="5" cy="5" r="4"/>'
MOVING = '<circle r="4"><animate attributeName="r" values="1;4" dur="1s"/></circle>'


def svg(body: str, attrs: str = 'viewBox="0 0 100 100"') -> str:
    return f"<svg {attrs}>{body}</svg>"


def test_a_rich_drawing_passes_unchanged_with_its_title() -> None:
    code = svg(
        """<title> A  kite </title>
        <defs>
          <linearGradient id="sky" x2="0" y2="1"><stop offset="0" stop-color="#0ea5e9"/><stop offset="1" stop-color="white" stop-opacity="0"/></linearGradient>
          <filter id="glow"><feGaussianBlur stdDeviation="4" result="b"/><feMerge><feMergeNode in="b"/><feMergeNode in="SourceGraphic"/></feMerge></filter>
          <clipPath id="frame"><rect width="90" height="90" rx="8"/></clipPath>
          <path id="route" d="M0 0C10 10 20 20 30 0"/>
        </defs>
        <g clip-path="url(#frame)" filter="url(#glow)"><rect width="100" height="100" fill="url(#sky)"/></g>
        <g><animateMotion dur="4s" begin="-1.5s" repeatCount="indefinite"><mpath xlink:href="#route"/></animateMotion><use href="#route"/></g>
        <text x="5" y="9">Fly &amp; <tspan font-weight="700">float</tspan></text>"""
    )
    checked = check_svg(f"\n{code}  ")
    assert checked.code == code
    assert checked.title == "A kite"
    assert check_svg(svg(DOT, 'width="40" height="20px"')).title is None


@pytest.mark.parametrize(
    ("code", "problem"),
    [
        ("", "not well formed"),
        ("<svg viewBox='0 0 9 9'><g></svg>", "not well formed"),
        (svg("you & me"), "not well formed"),
        ("<html/>", "must be one <svg>"),
        (svg(DOT, ""), "needs a viewBox"),
        (svg(DOT, 'viewBox="0 0 0 9"'), "needs a viewBox"),
        (svg("<defs>" + DOT + "</defs>"), "nothing in it is drawn"),
        ('<!DOCTYPE svg [<!ENTITY a "b">]>' + svg(DOT), "no DOCTYPE"),
        (svg("<?php evil ?>" + DOT), "processing instructions"),
        (svg("<script>alert(1)</script>"), "<script> is not drawn here"),
        (svg("<style>.a{fill:red}</style>"), "put fill, stroke"),
        (svg('<image href="https://evil.example/a.png"/>'), "draw it with shapes"),
        (svg("<foreignObject><iframe/></foreignObject>"), "use <text>"),
        (svg("<svg>" + DOT + "</svg>"), "<svg> is not drawn here"),
        (svg('<circle r="4" onload="alert(1)"/>'), "onload does nothing"),
        (svg('<use href="https://evil.example/a.svg#x"/>'), "inside the drawing"),
        (svg('<circle r="4" fill="url(https://evil.example/#x)"/>'), "only use url(#id)"),
        (svg('<circle r="4" style="fill:url(#missing)"/>'), "#missing is used"),
        (svg('<use href="#gone"/>'), "#gone is used"),
        (svg('<circle r="4"><animate attributeName="r" to="9" begin="click" dur="1s"/></circle>'), 'begin="click"'),
        (svg('<circle r="4"><animate attributeName="r" to="9"/></circle>'), "needs a dur"),
        (svg('<linearGradient id="g"><animate attributeName="x1" to="1" dur="1s"/></linearGradient>' + DOT), "does not play"),
        (svg('<clipPath id="c" clipPathUnits="objectBoundingBox"/>' + DOT), "own units"),
        (svg(DOT * ELEMENTS_MAX), f"at most {ELEMENTS_MAX} elements"),
        (svg("<g>" * DEPTH_MAX + "</g>" * DEPTH_MAX), "deep"),
        (svg(MOVING * (ANIMATIONS_MAX + 1)), "animations"),
        (svg('<filter id="f"/>' + '<circle r="4" filter="url(#f)"/>' * (FILTERED_MAX + 1)), "with a filter"),
        (svg(f'<path d="M0 0{"C1 2 3 4 5 6" * 2550}"/>'), "too many curves"),
        (svg(DOT + " " * CHARS_MAX), "characters of SVG code"),
    ],
)
def test_what_the_overlay_does_not_draw_is_refused_with_what_to_change(code: str, problem: str) -> None:
    with pytest.raises(ValueError, match=re.escape(problem)):
        check_svg(code)


def test_a_drawing_that_multiplies_itself_is_counted_not_expanded() -> None:
    layers = "".join(f'<g id="l{i + 1}">{f"""<use href="#l{i}"/>""" * 10}</g>' for i in range(20))
    with pytest.raises(ValueError, match="what each <use> draws"):
        check_svg(svg(f'<defs><g id="l0">{DOT}</g>{layers}</defs><use href="#l20"/>'))
    assert check_svg(svg(f'<g id="loop">{DOT}<use href="#loop"/></g>'))


def test_the_limits_are_the_overlays() -> None:
    source = (Path(__file__).parents[3] / "packages/action-overlay/src/svg/document.ts").read_text()
    block = source[source.index("SVG_LIMITS = {") : source.index("} as const")]
    limits = {name: int(value.replace("_", "")) for name, value in re.findall(r"(\w+): ([\d_]+)", block)}
    assert limits == {
        "chars": CHARS_MAX, "elements": ELEMENTS_MAX, "depth": DEPTH_MAX,
        "points": POINTS_MAX, "animations": ANIMATIONS_MAX, "filtered": FILTERED_MAX,
    }
