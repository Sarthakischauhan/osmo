"""A stand-in for pyautogui in the desktop worker's tests: records each call in a file instead of moving anything."""
import json
import os

FAILSAFE = True
PAUSE = 0.1
_LOG = os.environ.get('FAKE_PYAUTOGUI_LOG')


class FailSafeException(Exception):
    pass


def _record(*call):
    if _LOG:
        with open(_LOG, 'a') as log:
            log.write(json.dumps([*call, FAILSAFE]) + '\n')


def click(x, y, button='left'):
    if x == 0 and y == 0:
        raise FailSafeException('corner')
    _record('click', x, y, button)


def write(char):
    _record('write', char)


def press(key):
    _record('press', key)


def hotkey(*keys):
    _record('hotkey', *keys)


def keyUp(key, _pause=True):
    _record('keyUp', key)


def scroll(amount):
    _record('scroll', amount)
