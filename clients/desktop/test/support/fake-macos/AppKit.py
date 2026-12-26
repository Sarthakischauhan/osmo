"""Fake AppKit for the desktop worker's tests (see _world.py)."""
import _world


class _Size:
    def __init__(self, width, height):
        self.width, self.height = width, height


class _Frame:
    size = _Size(*_world.SCREEN)


class NSScreen:
    def frame(self):
        return _Frame()

    @staticmethod
    def screens():
        return [NSScreen()]


class _App:
    def processIdentifier(self):
        return _world.PID

    def localizedName(self):
        return 'Mail'

    def bundleIdentifier(self):
        return 'com.apple.mail'


class NSWorkspace:
    @staticmethod
    def sharedWorkspace():
        return NSWorkspace()

    def frontmostApplication(self):
        return _App()

    def launchApplication_(self, name):
        return True
