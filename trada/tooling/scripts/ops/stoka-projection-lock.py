"""Write one bounded atomic SQL/ACK message to the existing session's FIFO fd 8.
No DB/network connection, credentials, business rows, or external configuration.
"""
import os
import re
import sys


def predicate(restore_mode, overlap=False):
    expected = [
        "((hashtext('stoka_restore')::bigint & 4294967295), (hashtext('run')::bigint & 4294967295), 2, 'ExclusiveLock')",
        "(0::bigint, 821074001::bigint, 1, 'ExclusiveLock')",
        f"(0::bigint, 821074002::bigint, 1, '{restore_mode}')",
    ]
    if overlap:
        expected.append("(0::bigint, 821074002::bigint, 1, 'ShareLock')")
    actual = "select classid::bigint,objid::bigint,objsubid::int,mode from pg_locks where locktype='advisory' and pid=pg_backend_pid() and granted and database=(select oid from pg_database where datname=current_database())"
    return "(with actual as (" + actual + "), expected(a,b,c,d) as (values " + ','.join(expected) + ") select (select count(*) from actual)=" + str(len(expected)) + " and not exists(select * from expected except select * from actual))"


def sql(mode):
    check = lambda p, message: f"if not {p} then raise exception '{message}'; end if;"
    body = []
    if mode == 'transition':
        body += [check(predicate('ExclusiveLock'), 'unexpected initial deployment locks'),
                 "if not pg_try_advisory_lock_shared(821074002) then raise exception 'shared deployment lock unavailable'; end if;",
                 check(predicate('ExclusiveLock', True), 'deployment overlap not proved'),
                 "if not pg_advisory_unlock(821074002) then raise exception 'exclusive deployment unlock failed'; end if;"]
    elif mode != 'assert':
        raise ValueError('unsupported lock phase operation')
    body.append(check(predicate('ShareLock'), 'unexpected projection deployment locks'))
    return 'DO $phase$ BEGIN ' + ' '.join(body) + ' END $phase$;'


def message(mode, marker):
    if not re.fullmatch(r'TRADA_DEPLOY_PROJECTION_LOCK_[1-9][0-9]*_[1-9][0-9]*', marker):
        raise ValueError('invalid ACK marker')
    return (sql(mode) + '\n\\warn ' + marker + '\n').encode('ascii')


def main():
    if len(sys.argv) != 3:
        raise ValueError('operation and unique ACK marker required')
    payload = message(sys.argv[1], sys.argv[2])
    limit = os.fpathconf(8, 'PC_PIPE_BUF')
    if len(payload) > limit:
        raise ValueError('phase SQL exceeds atomic FIFO write bound')
    if os.write(8, payload) != len(payload):
        raise RuntimeError('incomplete phase SQL write')


if __name__ == '__main__':
    main()
