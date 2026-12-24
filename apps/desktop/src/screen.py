"""What is on the screen, read from macOS Accessibility: the app in front and the controls of its focused window.

Read-only: no input, no shell, nothing written. Prints one JSON object:
  {"app": {"name", "bundle", "pid"}, "window": str, "elements": [...], "truncated": bool, "ms": int}
desktop-worker.py imports `read` instead of running this script, so AppKit loads once for every look.
Each element: {"id": "e<n>", "role", "label", "value"?, "rect": [x, y, w, h] as 0..1 of the primary display,
"enabled", "focused"}. Its `id` is only good for this one observation: the server acts on its rect, and checks the
same app is still in front before it does (input.py's `expect`).
"""
import json
import sys
import time

from AppKit import NSScreen, NSWorkspace
from ApplicationServices import (
    AXIsProcessTrusted,
    AXUIElementCopyAttributeValue,
    AXUIElementCreateApplication,
    AXValueGetValue,
    kAXErrorSuccess,
    kAXValueCGPointType,
    kAXValueCGSizeType,
)

# Bounds on one observation, so a huge window (a long web page, a big table) never stalls the agent.
MAX_ELEMENTS = 250
MAX_VISITED = 4000
MAX_DEPTH = 40
BUDGET_S = 1.5
TEXT_MAX = 120

# Roles worth acting on or reading. Static text is kept for context (a label, a heading, a message).
ROLES = {
    'AXButton', 'AXMenuButton', 'AXPopUpButton', 'AXCheckBox', 'AXRadioButton', 'AXDisclosureTriangle',
    'AXTextField', 'AXTextArea', 'AXSearchField', 'AXComboBox', 'AXSlider', 'AXIncrementor',
    'AXLink', 'AXTab', 'AXTabButton', 'AXMenuItem', 'AXMenuBarItem', 'AXCell', 'AXRow',
    'AXStaticText', 'AXImage', 'AXHeading', 'AXToolbarButton', 'AXDockItem',
}
# Inputs are kept even without a label: an empty text field is still where to type.
INPUTS = {'AXTextField', 'AXTextArea', 'AXSearchField', 'AXComboBox'}


def attribute(element, name):
    error, value = AXUIElementCopyAttributeValue(element, name, None)
    return value if error == kAXErrorSuccess else None


def text(value):
    if value is None:
        return ''
    if not isinstance(value, str):
        return ''
    return ' '.join(value.split())[:TEXT_MAX]


def rect(element):
    position, size = attribute(element, 'AXPosition'), attribute(element, 'AXSize')
    if position is None or size is None:
        return None
    ok_point, point = AXValueGetValue(position, kAXValueCGPointType, None)
    ok_size, extent = AXValueGetValue(size, kAXValueCGSizeType, None)
    if not ok_point or not ok_size or extent.width <= 1 or extent.height <= 1:
        return None
    return point.x, point.y, extent.width, extent.height


def read():
    """The front app and the controls of its focused window, as one JSON-ready dict."""
    started = time.monotonic()
    if not AXIsProcessTrusted():
        raise SystemExit('Allow Osmo in System Settings → Privacy & Security → Accessibility, then try again.')
    front = NSWorkspace.sharedWorkspace().frontmostApplication()
    if front is None:
        raise SystemExit('No app is in front')
    pid = int(front.processIdentifier())
    screen = NSScreen.screens()[0].frame()
    width, height = float(screen.size.width), float(screen.size.height)
    app = AXUIElementCreateApplication(pid)
    window = attribute(app, 'AXFocusedWindow') or attribute(app, 'AXMainWindow')
    elements = []
    truncated = False
    visited = 0
    stack = [(window, 0)] if window is not None else []
    while stack:
        if len(elements) >= MAX_ELEMENTS or visited >= MAX_VISITED or time.monotonic() - started > BUDGET_S:
            truncated = True
            break
        element, depth = stack.pop()
        visited += 1
        role = text(attribute(element, 'AXRole'))
        if role in ROLES:
            box = rect(element)
            if box is not None:
                x, y, w, h = box
                # Only what is on the primary display: input clicks there.
                if x + w > 0 and y + h > 0 and x < width and y < height:
                    value = attribute(element, 'AXValue')
                    label = (text(attribute(element, 'AXTitle')) or text(attribute(element, 'AXDescription'))
                             or text(attribute(element, 'AXPlaceholderValue')) or text(attribute(element, 'AXHelp')))
                    shown = text(value) if isinstance(value, str) else ''
                    if role == 'AXStaticText' and not label:
                        label, shown = shown, ''
                    if label or shown or role in INPUTS:
                        item = {
                            'id': f'e{len(elements) + 1}',
                            'role': role.removeprefix('AX'),
                            'label': label,
                            'rect': [round(max(0.0, x / width), 4), round(max(0.0, y / height), 4),
                                     round(min(w, width) / width, 4), round(min(h, height) / height, 4)],
                            'enabled': attribute(element, 'AXEnabled') is not False,
                            'focused': attribute(element, 'AXFocused') is True,
                        }
                        if shown:
                            item['value'] = shown
                        elements.append(item)
        if depth < MAX_DEPTH:
            children = attribute(element, 'AXChildren') or []
            # Reversed onto the stack, so elements come out in reading order.
            stack.extend((child, depth + 1) for child in reversed(list(children)))
    return {
        'app': {'name': text(front.localizedName()), 'bundle': text(front.bundleIdentifier()), 'pid': pid},
        'window': text(attribute(window, 'AXTitle')) if window is not None else '',
        'elements': elements,
        'truncated': truncated,
        'ms': round((time.monotonic() - started) * 1000),
    }


def main():
    print(json.dumps(read()))


if __name__ == '__main__':
    try:
        main()
    except SystemExit:
        raise
    except Exception as exc:  # noqa: BLE001 - one line for the server, never a traceback with screen contents
        sys.exit(f'Could not read the screen: {type(exc).__name__}')
