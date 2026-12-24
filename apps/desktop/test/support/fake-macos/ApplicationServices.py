"""Fake ApplicationServices (macOS Accessibility) for the desktop worker's tests (see _world.py)."""
import _world

kAXErrorSuccess = 0
kAXErrorFailure = -25200
kAXErrorAttributeUnsupported = -25205
kAXErrorActionUnsupported = -25206
kAXValueCGPointType = 1
kAXValueCGSizeType = 2
kAXValueAXErrorType = 5


class _Missing:
    ax_error = True


class _Point:
    def __init__(self, x, y):
        self.x, self.y = x, y


class _Size:
    def __init__(self, width, height):
        self.width, self.height = width, height


class _Value:
    def __init__(self, kind, payload):
        self.kind, self.payload = kind, payload


def AXIsProcessTrusted():
    return True


def AXUIElementCreateApplication(pid):
    return _world.APP


def _attribute(element, name):
    spec = element.spec
    if element is _world.APP:
        if name in ('AXFocusedWindow', 'AXMainWindow'):
            return _world.WINDOW
        return None
    if name == 'AXRole':
        return spec.get('role')
    if name == 'AXChildren':
        return element.children
    if name == 'AXPosition':
        x, y, _, _ = spec.get('rect', [0, 0, 1000, 500])
        return _Value(kAXValueCGPointType, _Point(x, y))
    if name == 'AXSize':
        _, _, w, h = spec.get('rect', [0, 0, 1000, 500])
        return _Value(kAXValueCGSizeType, _Size(w, h))
    if name == 'AXTitle':
        return spec.get('title')
    if name == 'AXValue':
        return spec.get('value')
    if name == 'AXFocused':
        return spec.get('focused', False)
    if name == 'AXEnabled':
        return spec.get('enabled', True)
    return None


def AXUIElementCopyAttributeValue(element, name, _out):
    _world.record('get', element.name, name)
    value = _attribute(element, name)
    return (kAXErrorSuccess, value) if value is not None else (kAXErrorAttributeUnsupported, None)


def AXUIElementCopyMultipleAttributeValues(element, names, _options, _out):
    _world.record('get_many', element.name, len(names))
    return kAXErrorSuccess, [(_attribute(element, name) if _attribute(element, name) is not None else _Missing()) for name in names]


def AXValueGetTypeID():
    return 99


def AXValueGetType(value):
    return kAXValueAXErrorType if getattr(value, 'ax_error', False) else value.kind


def AXValueGetValue(value, kind, _out):
    return (value.kind == kind, value.payload)


def AXUIElementSetAttributeValue(element, name, value):
    _world.record('set', element.name, name, value)
    if element is _world.APP:
        return kAXErrorSuccess if name == 'AXManualAccessibility' else kAXErrorAttributeUnsupported
    spec = element.spec
    if name == 'AXFocused' and spec.get('role') in ('AXTextField', 'AXTextArea', 'AXSearchField', 'AXComboBox'):
        spec['focused'] = True
        return kAXErrorSuccess
    if name == 'AXSelectedText' and 'value' in spec:
        if not spec.get('ignores_insert'):
            spec['value'] = spec['value'] + value
        return kAXErrorSuccess
    return kAXErrorAttributeUnsupported


def AXUIElementPerformAction(element, action):
    _world.record('action', element.name, action)
    return kAXErrorSuccess if action in element.spec.get('actions', []) else kAXErrorActionUnsupported
