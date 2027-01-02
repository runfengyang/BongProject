#!/usr/bin/env python3
"""Upload a large release asset to an existing GitHub Release.

Small GitHub API calls run with the normal network state; only the heavy upload
runs over HTTP/1.1 with uploads.github.com pinned to a DoH-resolved IP. If a
Shadowrocket VPN is currently connected, it is paused only during the upload and
always restored (with retries) afterwards.
"""
import json
import os
import re
import subprocess
import sys
import time

REPO = sys.argv[1]
RELEASE_TAG = sys.argv[2]
ZIP = os.path.abspath(sys.argv[3])
ASSET_NAME = os.path.basename(ZIP)
LOCAL_SIZE = os.path.getsize(ZIP)
TOKEN = subprocess.check_output(['gh', 'auth', 'token'], text=True, stdin=subprocess.DEVNULL).strip()
UPLOAD_HOST = 'uploads.github.com'


def log(msg):
    print(f'[upload-asset] {msg}', flush=True)


def run(cmd, timeout=30, check=True):
    r = subprocess.run(cmd, capture_output=True, text=True, timeout=timeout, stdin=subprocess.DEVNULL)
    if check and r.returncode != 0:
        raise RuntimeError(f'{cmd[:4]} failed ({r.returncode}): {r.stderr.strip()[:300]}')
    return r.returncode, r.stdout.strip()


def gh_api(args, timeout=30):
    return run(['gh', 'api', *args], timeout=timeout, check=False)


def resolve_upload_ips():
    ips = []
    for url in [
        f'https://dns.alidns.com/resolve?name={UPLOAD_HOST}&type=A',
        f'https://doh.pub/dns-query?name={UPLOAD_HOST}&type=A',
        f'https://dns.google/resolve?name={UPLOAD_HOST}&type=A',
        f'https://cloudflare-dns.com/dns-query?name={UPLOAD_HOST}&type=A',
    ]:
        try:
            rc, out = run(['curl', '-sS', '--max-time', '6', '-H', 'accept: application/dns-json', url], timeout=8, check=False)
            if rc == 0 and out:
                for ans in json.loads(out).get('Answer', []):
                    ip = str(ans.get('data', ''))
                    if re.match(r'^\d+\.\d+\.\d+\.\d+$', ip) and ip not in ips:
                        ips.append(ip)
        except Exception:
            pass
    if not ips:
        ips.append('172.182.252.130')
    return ips


def find_shadowrocket_vpn():
    rc, out = run(['scutil', '--nc', 'list'], check=False)
    for line in out.splitlines():
        if 'Shadowrocket' in line:
            m = re.search(r'[0-9A-Fa-f]{8}-(?:[0-9A-Fa-f]{4}-){3}[0-9A-Fa-f]{12}', line)
            if m:
                return m.group(0)
    return ''


def vpn_status(vpn_id):
    _, out = run(['scutil', '--nc', 'status', vpn_id], check=False)
    return out.splitlines()[0] if out else ''


def restore_vpn(vpn_id):
    for _ in range(80):
        if vpn_status(vpn_id) == 'Connected':
            break
        run(['scutil', '--nc', 'start', vpn_id], check=False, timeout=5)
        time.sleep(0.5)
    if vpn_status(vpn_id) != 'Connected':
        log(f'WARNING: VPN {vpn_id} status is {vpn_status(vpn_id)} (expected Connected)')
    wait_api_ready()


def wait_api_ready():
    deadline = time.time() + 45
    while time.time() < deadline:
        rc, _ = gh_api([f'repos/{REPO}', '--jq', '.id'], timeout=12)
        if rc == 0:
            return
        time.sleep(2)
    log('WARNING: GitHub API still not reachable after VPN restore')


def release_id_for_tag():
    if RELEASE_TAG.isdigit():
        return int(RELEASE_TAG)
    _, out = gh_api([f'repos/{REPO}/releases/tags/{RELEASE_TAG}', '--jq', '.id'])
    return int(out)


def clean_existing_assets(rel_id):
    rc, out = gh_api([f'repos/{REPO}/releases/{rel_id}/assets', '--jq', f'.[] | select(.name=="{ASSET_NAME}") | .id'])
    if rc != 0:
        raise RuntimeError('failed to list existing assets (network error), refusing to delete blindly')
    for aid in [x for x in out.splitlines() if x.strip()]:
        log(f'deleting stale asset id={aid}')
        drc, _ = gh_api(['-X', 'DELETE', f'repos/{REPO}/releases/assets/{aid}'])
        if drc != 0:
            raise RuntimeError(f'failed to delete stale asset {aid}')


def find_remote_asset(rel_id):
    out = ''
    for _ in range(3):
        rc, out = gh_api([f'repos/{REPO}/releases/{rel_id}/assets', '--jq', f'.[] | select(.name=="{ASSET_NAME}") | {{size,state,digest}} | @json'])
        if rc == 0:
            break
        time.sleep(2)
    else:
        raise RuntimeError('asset query failed (network error)')
    if not out.strip():
        return None
    return json.loads(out.splitlines()[0])


def asset_already_good(rel_id):
    info = find_remote_asset(rel_id)
    return bool(info and info.get('size') == LOCAL_SIZE and info.get('state') == 'uploaded')


def main():
    rel_id = release_id_for_tag()
    ips = resolve_upload_ips()
    vpn_id = find_shadowrocket_vpn() if sys.platform == 'darwin' else ''
    was_connected = bool(vpn_id and vpn_status(vpn_id) == 'Connected')
    log(f'target release id={rel_id} asset={ASSET_NAME} size={LOCAL_SIZE} upload_ips={ips} pause_vpn={was_connected}')

    last_err = None
    for attempt in range(1, 4):
        try:
            if asset_already_good(rel_id):
                log(f'VERIFIED existing uploaded asset {ASSET_NAME} ({LOCAL_SIZE} bytes) — skipping upload')
                return
            clean_existing_assets(rel_id)
            url = f'https://{UPLOAD_HOST}/repos/{REPO}/releases/{rel_id}/assets?name={ASSET_NAME}'
            try:
                if was_connected:
                    log(f'pausing Shadowrocket VPN {vpn_id} for upload')
                    run(['scutil', '--nc', 'stop', vpn_id], timeout=10, check=False)
                    deadline = time.time() + 15
                    while time.time() < deadline and vpn_status(vpn_id) != 'Disconnected':
                        time.sleep(0.5)
                    time.sleep(2)

                for ip in ips:
                    resp_path = f'/tmp/bp-upload-{os.getpid()}.json'
                    try:
                        t0 = time.time()
                        with open(resp_path, 'wb') as outf:
                            proc = subprocess.Popen([
                                'curl', '--http1.1', '--connect-timeout', '15', '--max-time', '1500',
                                '--speed-limit', '102400', '--speed-time', '20', '-sS',
                                '--resolve', f'{UPLOAD_HOST}:443:{ip}',
                                '-H', f'Authorization: Bearer {TOKEN}',
                                '-H', 'Content-Type: application/zip',
                                '--data-binary', f'@{ZIP}',
                                '-w', '\nCURL_HTTP_STATUS=%{http_code}',
                                url,
                            ], stdout=outf, stderr=subprocess.PIPE, stdin=subprocess.DEVNULL)
                            try:
                                _, err = proc.communicate(timeout=1560)
                            except subprocess.TimeoutExpired:
                                proc.kill()
                                proc.wait()
                                raise RuntimeError(f'curl timed out for ip={ip}')
                        with open(resp_path, 'rb') as rf:
                            raw = rf.read()
                        marker = b'\nCURL_HTTP_STATUS='
                        idx = raw.rfind(marker)
                        status = raw[idx + len(marker):].decode().strip() if idx >= 0 else ''
                        body = raw[:idx] if idx >= 0 else raw
                        log(f'curl ip={ip} rc={proc.returncode} status={status} wall={time.time() - t0:.1f}s')
                        if proc.returncode != 0 or status != '201':
                            raise RuntimeError(f'bad upload response status={status} rc={proc.returncode} err={(err or b"").decode(errors="replace")[-160:]}')
                        info = json.loads(body.decode('utf-8'))
                        if info.get('size') != LOCAL_SIZE:
                            raise RuntimeError(f'size mismatch in response: {info.get("size")} != {LOCAL_SIZE}')
                        break
                    except Exception as e:
                        last_err = e
                        log(f'ip {ip} upload failed: {e}')
                        try:
                            if asset_already_good(rel_id):
                                log('server already has complete uploaded asset despite curl failure; accepting without re-upload')
                                break
                        except Exception:
                            pass
                        continue
                else:
                    raise RuntimeError(f'all upload IPs failed: {last_err}')
            finally:
                if was_connected:
                    log('restoring Shadowrocket VPN…')
                    restore_vpn(vpn_id)
                    log(f'VPN status: {vpn_status(vpn_id)}')

            remote = find_remote_asset(rel_id)
            if remote and remote.get('size') == LOCAL_SIZE and remote.get('state') == 'uploaded':
                log(f'VERIFIED uploaded asset {ASSET_NAME} ({LOCAL_SIZE} bytes)')
                return
            raise RuntimeError(f'remote asset verification failed: {remote}')
        except Exception as e:
            last_err = e
            log(f'attempt {attempt}/3 failed: {e}')
            if was_connected:
                restore_vpn(vpn_id)
            time.sleep(5)

    raise SystemExit(f'upload failed after 3 attempts: {last_err}')


if __name__ == '__main__':
    main()
