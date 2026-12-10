import urllib.request, struct, sys

def dims(data):
    if data[:8] == b'\x89PNG\r\n\x1a\n':
        w, h = struct.unpack('>II', data[16:24])
        return f'PNG {w}x{h}'
    if data[:4] == b'\x00\x00\x01\x00':
        w, h = data[4], data[5]  # 1 byte each; 0 means 256
        return f'ICO {w or 256}x{h or 256}'
    if data[:2] == b'BM':
        w, h = struct.unpack('<ii', data[18:26])
        return f'BMP {w}x{h}'
    return f'?? len={len(data)} head={data[:4]!r}'

tests = [
    ('ddg github', 'https://icons.duckduckgo.com/ip3/github.com.ico'),
    ('ddg google', 'https://icons.duckduckgo.com/ip3/google.com.ico'),
    ('ddg yandex', 'https://icons.duckduckgo.com/ip3/yandex.ru.ico'),
    ('google sz=64', 'https://s2.google.com/s2/favicons?sz=64&domain_url=https://github.com'),
    ('google sz=128', 'https://s2.google.com/s2/favicons?sz=128&domain_url=https://github.com'),
    ('google sz=256', 'https://s2.google.com/s2/favicons?sz=256&domain_url=https://github.com'),
]
for name, url in tests:
    try:
        req = urllib.request.Request(url, headers={'User-Agent': 'Mozilla/5.0'})
        data = urllib.request.urlopen(req, timeout=15).read()
        print(f'{name:14} -> {dims(data):12} {len(data)} bytes')
    except Exception as e:
        print(f'{name:14} -> ERROR {e}')