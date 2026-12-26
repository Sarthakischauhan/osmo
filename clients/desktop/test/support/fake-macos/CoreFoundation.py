"""Fake CoreFoundation for the desktop worker's tests."""


def CFGetTypeID(value):
    return 99 if getattr(value, 'ax_error', False) else 1
