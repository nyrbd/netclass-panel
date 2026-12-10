"""Read-only workstation telemetry for NetClass on macOS and Linux."""
import argparse
import getpass
import http.client
import ipaddress
import json
import platform
import re
import shutil
import ssl
import subprocess
import time
from pathlib import Path
from urllib.parse import urlsplit


def memory_percent():
    if platform.system() == 'Linux':
        rows = Path('/proc/meminfo').read_text().splitlines()
        values = {r.split(':')[0]: int(r.split()[1]) for r in rows if len(r.split()) >= 2}
        return round(100 * (1 - values['MemAvailable'] / values['MemTotal']), 1)
    if platform.system() == 'Darwin':
        stats = subprocess.check_output(['vm_stat'], text=True, timeout=4)
        page_size = int(re.search(r'page size of (\d+) bytes', stats)[1])
        pages = dict(re.findall(r'Pages (free|inactive|speculative):\s*(\d+)', stats))
        total = int(subprocess.check_output(['sysctl', '-n', 'hw.memsize'], timeout=4))
        available = page_size * sum(map(int, pages.values()))
        return round(max(0, min(100, 100 * (1 - available / total))), 1)
    return None


def report(server, token, context):
    conn = http.client.HTTPSConnection(server.hostname, server.port or 443, context=context, timeout=10)
    try:
        conn.connect()
        addr = ipaddress.ip_address(conn.sock.getsockname()[0])
        disk = shutil.disk_usage(Path.home())
        try:
            ram = memory_percent()
        except (OSError, ValueError, KeyError, TypeError, subprocess.SubprocessError):
            ram = None
        data = dict(ram=ram, disk=round(100 * disk.used / disk.total, 1))
        if addr.version == 4:
            data['network'] = {'ip': str(addr)}
        conn.request('POST', '/api/agent', json.dumps(data), {
            'Content-Type': 'application/json', 'Authorization': 'Bearer ' + token})
        response = conn.getresponse()
        response.read()
        return response.status
    finally:
        conn.close()


def main():
    parser = argparse.ArgumentParser(description='NetClass диагностика агенті')
    parser.add_argument('--server', required=True)
    parser.add_argument('--ca', help='Жергілікті сервердің class-ca.crt файлы')
    args = parser.parse_args()
    server = urlsplit(args.server)
    if server.scheme != 'https' or not server.hostname or server.username or server.password or server.path not in ('','/') or server.query or server.fragment:
        parser.error('Сервердің HTTPS адресін енгізіңіз')
    context = ssl.create_default_context(cafile=args.ca)
    token = getpass.getpass('ПК тіркеу коды: ').strip()
    if not token:
        parser.error('ПК тіркеу коды қажет')
    last = None
    while True:
        try:
            status = report(server, token, context)
            if status in (401, 403):
                raise SystemExit('Тіркеу коды қабылданбады.')
            message = 'Агент қосылды · есеп әр 8 секунд сайын жіберіледі.' if status == 200 else f'HTTP {status}'
        except (OSError, http.client.HTTPException) as exc:
            message = f'Байланыс қатесі: {exc}'
        if message != last:
            print(message, flush=True)
            last = message
        time.sleep(8)


if __name__ == '__main__':
    try:
        main()
    except KeyboardInterrupt:
        pass
