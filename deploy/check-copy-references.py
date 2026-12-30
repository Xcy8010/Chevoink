"""Read-only check for protected login services. Never print process data."""
import os
import sys

SERVICES = {b'/usr/lib/systemd/systemd', b'/usr/lib/systemd/systemd-executor', b'/usr/sbin/sshd'}
ROOT = b'/opt/chevoink/app'
SERVICE_UID = 1000


def check(pid, inode):
    base = b'/proc/' + pid
    handle = os.open(base, os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        # Anchor the reads to this process, including when its PID is reused.
        proc = b'/proc/self/fd/%d/' % handle

        def same_service():
            info = os.fstat(handle)
            exe = os.readlink(proc + b'exe')
            return (info.st_uid == SERVICE_UID and info.st_ino == inode and
                    exe in SERVICES and os.path.samefile(exe, proc + b'exe') and
                    os.stat(exe).st_uid == 0 and not os.stat(exe).st_mode & 0o022 and
                    os.path.samefile(proc + b'ns/mnt', '/proc/self/ns/mnt') and
                    os.path.samefile(proc + b'root', '/') and os.readlink(proc + b'cwd') == b'/')

        if not same_service():
            return False
        for name in os.listdir(proc + b'fd'):
            try:
                target = os.readlink(proc + b'fd/' + name)
            except FileNotFoundError:
                continue
            if ROOT in target:
                return False
        with open(proc + b'maps', 'rb') as mappings:
            if any(ROOT in line for line in mappings):
                return False
        return same_service() and os.stat(base).st_ino == inode
    finally:
        os.close(handle)


def main():
    if os.geteuid() != 0 or len(sys.argv) != 1:
        return 1
    data = sys.stdin.buffer.read(4097)
    if not data or len(data) > 4096:
        return 1
    for row in data.splitlines():
        pid, inode = row.split()
        if not pid.isdigit() or not inode.isdigit() or not check(pid, int(inode)):
            return 1
    sys.stdout.write('verified-v1\n')
    return 0


if __name__ == '__main__':
    try:
        sys.exit(main())
    except (OSError, ValueError):
        sys.exit(1)
