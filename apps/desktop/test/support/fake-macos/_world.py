"""The fake Mac behind the fake AppKit and ApplicationServices: one app in front, its window's controls from the JSON file
FAKE_AX_TREE, and every Accessibility call recorded (FAKE_AX_LOG) so the desktop worker's tests can check what it did."""
import json
import os

_LOG = os.environ.get('FAKE_AX_LOG')
SCREEN = (1000.0, 500.0)
PID = int(os.environ.get('FAKE_AX_PID', '501'))


def record(*call):
    if _LOG:
        with open(_LOG, 'a') as log:
            log.write(json.dumps(list(call)) + '\n')


class Element:
    """One Accessibility element of the fake tree."""

    def __init__(self, spec):
        self.spec = spec
        self.children = [Element(child) for child in spec.get('children', [])]

    @property
    def name(self):
        return self.spec.get('name', self.spec.get('role', '?'))


def _load():
    path = os.environ.get('FAKE_AX_TREE')
    if not path:
        return None
    with open(path) as handle:
        return Element(json.load(handle))


WINDOW = _load()
APP = Element({'name': 'app', 'role': 'AXApplication'})
