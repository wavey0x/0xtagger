"""The one command: where it finds the book, what may write to it, and the
refusal to let an outage read as an answer."""

import io
import json
import subprocess
import sys

import pytest

from oxtagger import cli
from fixture_book import ADDRESS, TOKEN, fixture_book, put

OTHER = '0x' + 'cd' * 20


@pytest.fixture(autouse=True)
def elsewhere(tmp_path, monkeypatch):
    """No test may read this machine's real book, config or token."""
    monkeypatch.setenv('XDG_CONFIG_HOME', str(tmp_path / 'config'))
    monkeypatch.delenv('OXTAGGER_BOOK_URL', raising=False)
    monkeypatch.delenv('CREDENTIALS_DIRECTORY', raising=False)


def configure(book_url='http://127.0.0.1:8712', token=TOKEN, mode=0o600):
    path = cli.private_link()
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(f'{book_url}#key={token}\n')
    path.chmod(mode)
    return path


@pytest.fixture
def served():
    """Serve one crafted snapshot on loopback and return its URL."""
    import json as _json
    import threading
    from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

    body = {'records': []}

    class Handler(BaseHTTPRequestHandler):
        def do_GET(self):
            payload = _json.dumps(body).encode()
            self.send_response(200)
            self.send_header('Content-Type', 'application/json')
            self.send_header('Content-Length', str(len(payload)))
            self.end_headers()
            self.wfile.write(payload)

        def log_message(self, *args):
            pass

    httpd = ThreadingHTTPServer(('127.0.0.1', 0), Handler)
    threading.Thread(target=httpd.serve_forever, daemon=True).start()

    def serve(snapshot):
        body.clear()
        body.update(snapshot)
        return f'http://127.0.0.1:{httpd.server_address[1]}'

    yield serve
    httpd.shutdown()


def test_unconnected_lookup_reports_local_setup_outside_the_checkout(tmp_path):
    """An agent uses the installed modules, without the checkout on its import path."""
    answer = subprocess.run(
        [sys.executable, '-I', '-m', 'oxtagger.cli', 'lookup', '--find', 'Treasury', '--json'],
        cwd=tmp_path, capture_output=True, text=True)
    assert answer.returncode == 1
    assert answer.stdout == ''
    assert 'No saved CLI connection' in answer.stderr
    assert str(tmp_path / 'config/0xtagger/private-link') in answer.stderr
    assert '0xtagger connect' in answer.stderr


def test_a_remote_book_must_be_reached_over_https():
    configure(book_url='http://electro.example/0xtagger')
    with pytest.raises(SystemExit) as refused:
        cli.lookup([ADDRESS])
    assert 'not https' in str(refused.value)

    configure(book_url='https://electro.example/0xtagger/')
    assert cli.connection() == ('https://electro.example/0xtagger', TOKEN)


def test_a_pasted_connect_link_is_not_a_book_url():
    """The extension's link carries the key in its fragment. It must be refused,
    and the refusal must not repeat what it was handed."""
    secret = 'test-only-not-a-real-key'
    for raw in [f'https://electro.example/0xtagger#key={secret}',
                f'https://name:{secret}@electro.example/0xtagger',
                f'https://electro.example/0xtagger?key={secret}']:
        configure(book_url=raw)
        with pytest.raises(cli.Unconfigured) as refused:
            cli.connection()
        assert secret not in str(refused.value)

    configure(book_url='https:///0xtagger')
    with pytest.raises(cli.Unconfigured) as refused:
        cli.connection()
    assert 'names no host' in str(refused.value)


def test_a_reply_this_program_cannot_read_is_not_a_book(served, capsys):
    """A record with no name would raise on the way to being printed, so a
    snapshot we do not understand is an outage, not an address without a tag."""
    valid = {'address': ADDRESS, 'scope': 'global', 'tags': ['X'], 'version': 'one'}
    for records in [[dict(valid, tags=[])], [dict(valid, tags=['x' * 81])], [dict(valid, tags=['A', 'a'])],
                    [dict(valid, tags=[7])], [dict(valid, source='?')], [dict(valid, description='x' * 1025)],
                    [dict(valid, address='junk')], [dict(valid, scope='nonsense')], [dict(valid, version='')],
                    [valid, valid], ['not a record']]:
        configure(book_url=served({'records': records}))
        with pytest.raises(cli.Unavailable):
            cli.records_of(*cli.connection())
        assert cli.lookup([ADDRESS]) == 2
        printed = capsys.readouterr()
        assert 'not a 0xtagger book' in printed.err
        # Not one word about the address itself.
        assert printed.out == ''


def test_an_invalid_port_does_not_repeat_what_was_configured(capsys):
    """Python names the offending port in its own message, so the refusal must
    not pass that message along."""
    secret = 'test-only-sentinel'
    configure(book_url=f'https://host:{secret}/0xtagger')
    with pytest.raises(SystemExit) as refused:
        cli.lookup([ADDRESS])
    assert secret not in str(refused.value)
    assert secret not in capsys.readouterr().err


def test_a_snapshot_it_can_read_is_reported(served, capsys):
    configure(book_url=served({'records': [
        {'address': ADDRESS, 'scope': 'global', 'tags': ['Treasury'], 'version': 'one', 'source': 'some:source'}]}))
    assert cli.lookup([ADDRESS]) == 0
    assert 'Treasury' in capsys.readouterr().out


def test_service_credential_is_preferred_over_interactive_file(tmp_path, monkeypatch):
    configure()
    directory = tmp_path / 'credentials'
    directory.mkdir()
    monkeypatch.setenv('CREDENTIALS_DIRECTORY', str(directory))
    with pytest.raises(cli.Unconfigured):
        cli.connection()
    url = 'https://service.example'
    monkeypatch.setenv('OXTAGGER_BOOK_URL', url)
    with pytest.raises(cli.Unconfigured, match='service key') as refused:
        cli.connection()
    assert '0xtagger connect' not in str(refused.value)
    path = directory / '0xtagger-key'
    key = 'service'.ljust(43, 'A')
    path.write_text(key)
    path.chmod(0o440)
    assert cli.connection() == (url, key)
    path.chmod(0o444)
    with pytest.raises(cli.Unconfigured, match='readable by others'):
        cli.connection()


def test_a_url_that_cannot_be_parsed_is_a_misconfiguration_not_an_outage():
    """Reported as bad configuration, exit 1, rather than left to fail later as
    an unreachable book — and never with a traceback."""
    secret = 'test-only-not-a-real-key'
    for raw in ['https://host:notaport/0xtagger', 'https://host:99999/0xtagger',
                f'https://[oops/0xtagger#key={secret}']:
        configure(book_url=raw)
        with pytest.raises(cli.Unconfigured) as refused:
            cli.connection()
        assert secret not in str(refused.value)
        with pytest.raises(SystemExit) as exit_code:
            cli.lookup([ADDRESS])
        assert exit_code.value.code != 2


def test_a_url_override_cannot_redirect_an_interactive_key(book, monkeypatch):
    monkeypatch.setenv('OXTAGGER_BOOK_URL', 'https://other.example')
    with pytest.raises(SystemExit, match='service credential'):
        cli.lookup([ADDRESS])
    assert book.sent == []


def test_writing_needs_a_token_and_refuses_one_others_can_read():
    with pytest.raises(cli.Unconfigured) as refused:
        cli.connection()
    assert str(cli.private_link()) in str(refused.value)

    path = configure(mode=0o644)
    with pytest.raises(cli.Unconfigured) as refused:
        cli.connection()
    assert 'readable by others' in str(refused.value)
    # Whatever is said about the file, the secret itself is never in it.
    assert TOKEN not in str(refused.value)

    path.chmod(0o600)
    assert cli.connection()[1] == TOKEN


def test_an_empty_token_file_is_not_a_credential():
    configure(token='')
    with pytest.raises(cli.Unconfigured) as refused:
        cli.connection()
    assert 'complete private link' in str(refused.value)


def test_an_unavailable_book_is_never_an_answer(monkeypatch, capsys):
    configure(book_url='https://electro.example/0xtagger')

    def unreachable(url, token):
        raise cli.Unavailable('electro.example could not be reached')

    monkeypatch.setattr(cli, 'records_of', unreachable)
    assert cli.lookup([ADDRESS]) == 2
    printed = capsys.readouterr()
    assert 'unavailable' in printed.err
    # Not one word about the address itself.
    assert printed.out == ''


def test_an_unavailable_book_carries_no_results_key(monkeypatch, capsys):
    configure(book_url='https://electro.example/0xtagger')

    def unreachable(url, token):
        raise cli.Unavailable('electro.example could not be reached')

    monkeypatch.setattr(cli, 'records_of', unreachable)
    assert cli.lookup([ADDRESS, '--json']) == 2
    assert 'results' not in json.loads(capsys.readouterr().out)


def test_multiple_lookups_keep_input_order_and_prefer_the_requested_scope(book, capsys):
    cli.add([f'{ADDRESS}=Global', f'{OTHER}=Other'])
    cli.add(['--chain', '1', f'{ADDRESS}=Ethereum'])
    third = '0x' + 'ef' * 20
    cli.add(['--chain', '8453', f'{third}=Payroll'])
    capsys.readouterr()
    assert cli.lookup([third, OTHER, ADDRESS, ADDRESS.upper(), '--chain', '1', '--json']) == 0
    rows = json.loads(capsys.readouterr().out)['results']
    assert rows[0] == {'address': third, 'found': False, 'elsewhere': ['Base']}
    assert [row['label'] for row in rows[1:]] == ['Other', 'Ethereum']
    assert cli.lookup([ADDRESS, '--json']) == 0
    assert [row['label'] for row in json.loads(capsys.readouterr().out)['results']] == ['Global', 'Ethereum']


def test_only_serve_pays_for_the_web_framework(tmp_path):
    """A lookup is the frequent operation; it must not import a web framework."""
    answer = subprocess.run(
        [sys.executable, '-I', '-c',
         'import oxtagger.cli, sys; print(bool({"fastapi", "uvicorn"} & set(sys.modules)))'],
        capture_output=True, text=True, cwd=tmp_path, check=True)
    assert answer.stdout.strip() == 'False'


# ---------------------------------------------------------------------------
# add
# ---------------------------------------------------------------------------

@pytest.fixture
def book(monkeypatch, tmp_path):
    """The real app, reached the way the command reaches it, counting requests
    and keeping every header the command chose to send."""
    from fastapi.testclient import TestClient

    client = TestClient(fixture_book(tmp_path / 'book.sqlite3'))
    sent = []

    def request(url, *, method='GET', token=None, body=None):
        headers = {'Authorization': f'Bearer {token}'} if token else {}
        sent.append((method, headers))
        from urllib.parse import urlsplit as split
        answer = client.request(method, split(url).path, headers=headers, json=body)
        return answer.status_code, answer.json()

    monkeypatch.setattr(cli, 'request', request)
    configure()
    client.sent = sent
    return client


def test_lookup_sends_the_key_on_the_first_request(book, capsys):
    saved = put(book, ['Treasury'])
    assert saved.status_code == 200
    assert cli.lookup([ADDRESS]) == 0
    assert 'Treasury' in capsys.readouterr().out
    assert book.sent == [
        ('GET', {'Authorization': f'Bearer {TOKEN}'})]


def test_lookup_requires_a_private_link_before_sending(book):
    path = cli.private_link()
    path.chmod(0o644)
    with pytest.raises(SystemExit, match='readable by others'):
        cli.lookup([ADDRESS])
    path.unlink()
    with pytest.raises(SystemExit, match='No saved CLI connection'):
        cli.lookup([ADDRESS])
    assert book.sent == []


def test_lookup_stops_after_a_rejected_token(book, monkeypatch, capsys):
    wrong = 'test-only-wrong-token'.ljust(43, 'A')
    configure(token=wrong)
    assert cli.lookup([ADDRESS, '--json']) == 2
    printed = capsys.readouterr()
    assert 'book answered 401' in printed.err
    assert 'results' not in json.loads(printed.out)
    assert wrong not in printed.out + printed.err
    assert book.sent == [
        ('GET', {'Authorization': f'Bearer {wrong}'})]


def held(book):
    answer = book.get('/tags', headers={'Authorization': f'Bearer {TOKEN}'})
    return {(r['address'], r['scope']): r for r in answer.json()['records']}


def writes(book):
    return sum(method in {'POST', 'PUT'} for method, _ in book.sent)


@pytest.mark.parametrize('write', [cli.add, cli.rename])
def test_writes_reject_conflicting_or_empty_scopes(write):
    for argv in [['--chain', '1', '--global', f'{ADDRESS}=Treasury'],
                 ['--chain', '', f'{ADDRESS}=Treasury']]:
        with pytest.raises(SystemExit) as refused:
            write(argv)
        assert refused.value.code == 1  # bad input never means book unavailable


def test_writes_default_to_all_networks_and_preserve_chain_overrides(book):
    assert cli.add(['--chain', '1', f'{ADDRESS}=Ethereum treasury']) == 0
    assert cli.add([f'{ADDRESS}=Treasury']) == 0
    before = held(book)[(ADDRESS, 'eip155:1')]
    assert held(book)[(ADDRESS, 'global')]['tags'] == ['Treasury']
    assert cli.rename([f'{ADDRESS}=Our treasury', '--json']) == 0
    assert held(book)[(ADDRESS, 'global')]['tags'] == ['Our treasury']
    assert held(book)[(ADDRESS, 'eip155:1')] == before


@pytest.mark.parametrize('write', [cli.add, cli.rename])
def test_writes_take_no_token_argument(write):
    with pytest.raises(SystemExit) as refused:
        write(['--chain', '1', '--token', TOKEN, f'{ADDRESS}=Treasury'])
    assert refused.value.code == 1


@pytest.mark.parametrize('write', [cli.add, cli.rename])
def test_writes_check_every_name_before_sending_anything(book, write):
    for wrong in ['0xnope=Treasury', f'{ADDRESS}=', f'{ADDRESS}={"x" * 81}',
                  f'{ADDRESS}=bad\x07tag']:
        with pytest.raises(SystemExit):
            write(['--chain', '1', wrong])
    with pytest.raises(SystemExit):
        write(['--chain', '1', *[f'{ADDRESS}=Name {i}' for i in range(33)]])
    # Nothing was sent on the way to any of those refusals.
    assert writes(book) == 0


def test_a_hash_is_a_comment_only_at_the_start_of_a_line(book):
    """`Curve DAO #1` is a name. Writing half of it would be worse than
    refusing the line."""
    assert cli.add(['--chain', '1', f'{ADDRESS}=DA0 #1',
                    f'{OTHER}  Vault #2 (old)', '# a whole-line comment', '']) == 0
    assert {key: record['tags'] for key, record in held(book).items()} == {
        (ADDRESS, 'eip155:1'): ['DA0 #1'],
        (OTHER, 'eip155:1'): ['Vault #2 (old)']}


def test_a_hash_in_a_name_survives_file_input(book, tmp_path):
    names = tmp_path / 'names.txt'
    names.write_text(f'  # whole-line comment\n{ADDRESS}  DAO #1\n', encoding='utf-8')
    assert cli.add(['--chain', '1', '--file', str(names)]) == 0
    assert held(book)[(ADDRESS, 'eip155:1')]['tags'] == ['DAO #1']


def test_file_additions_preserve_first_spelling_and_separators_in_names(book, tmp_path):
    names = tmp_path / 'names.txt'
    names.write_text(f'{ADDRESS} payroll\n{ADDRESS} Vault = #2\n{OTHER} = Legal\n', encoding='utf-8-sig')
    assert cli.add([f'{ADDRESS}=Payroll', '--file', str(names)]) == 0
    assert {key: record['tags'] for key, record in held(book).items()} == {
        (ADDRESS, 'global'): ['Payroll', 'Vault = #2'],
        (OTHER, 'global'): ['Legal']}


def test_piped_additions_accept_a_leading_byte_order_mark(book, monkeypatch):
    piped = f'{ADDRESS} Treasury\n{OTHER} Payroll\n'.encode('utf-8-sig')
    monkeypatch.setattr('sys.stdin', io.TextIOWrapper(io.BytesIO(piped), encoding='utf-8'))
    assert cli.add(['--file', '-']) == 0
    assert {key: record['tags'] for key, record in held(book).items()} == {
        (ADDRESS, 'global'): ['Treasury'], (OTHER, 'global'): ['Payroll']}


def test_unreadable_file_stops_the_whole_batch_before_writing(book, tmp_path):
    names = tmp_path / 'names.txt'
    names.write_bytes(f'{ADDRESS} Treasury\n'.encode() + b'\xff')
    with pytest.raises(SystemExit, match='UTF-8'):
        cli.add(['--file', str(names)])
    assert writes(book) == 0


def test_an_unaccountable_capacity_reply_is_not_retried(book, monkeypatch, capsys):
    """A malformed 409 cannot silently drop a requested addition."""
    foreign = '0x' + 'ef' * 20
    answers = [
        (409, {'code': 'tag_limit', 'at_capacity': [
            {'address': foreign, 'scope': 'eip155:1', 'limit': 32,
             'available': 0, 'requested_new': 1}]}),
        (409, {'code': 'tag_limit', 'at_capacity': [
            {'address': ADDRESS, 'scope': 'global', 'limit': 32,
             'available': 0, 'requested_new': 1}]}),
        (409, {'code': 'tag_limit', 'at_capacity': [
            {'address': ADDRESS, 'scope': 'eip155:1', 'limit': 32,
             'available': 1, 'requested_new': 1}]}),
        (409, {'code': 'tag_limit', 'at_capacity': 'not a list'}),
        (409, {}),
    ]
    for answer in answers:
        sent = []
        monkeypatch.setattr(cli, 'request',
                            lambda *a, _answer=answer, **k: (sent.append(1), _answer)[1])
        assert cli.add(['--chain', '1', f'{ADDRESS}=Mine']) == 2
        printed = capsys.readouterr()
        assert 'nothing was written' in printed.err
        assert printed.out == ''
        # Refused, not retried.
        assert len(sent) == 1


def test_add_reads_either_form_and_groups_multiple_names_in_order(book):
    assert cli.add(['--chain', '1', f'{ADDRESS}=Balancer Vault',
                    f'{ADDRESS}=balancer vault', f'{ADDRESS}=Vault #2',
                    f'{OTHER}  Payroll']) == 0
    assert {key: record['tags'] for key, record in held(book).items()} == {
        (ADDRESS, 'eip155:1'): ['Balancer Vault', 'Vault #2'],
        (OTHER, 'eip155:1'): ['Payroll']}
    assert writes(book) == 1


def test_add_creates_a_chain_record_sourced_to_agent(book, capsys):
    assert cli.add(['--chain', '1', f'{ADDRESS}=Balancer Vault']) == 0
    record = held(book)[(ADDRESS, 'eip155:1')]
    assert record['tags'] == ['Balancer Vault']
    assert record['source'] == 'agent'
    assert 'created' in capsys.readouterr().out


@pytest.mark.parametrize('source,name', [('agent', 'Agent'), ('styfi:page', 'stYFI'), ('yrisk:page', 'yRisk')])
def test_lookup_names_the_source(capsys, source, name):
    cli.report([cli.entry({'address': ADDRESS, 'scope': 'eip155:1',
                           'tags': ['Balancer Vault'], 'source': source})],
               'http://127.0.0.1:8712', False)
    assert f'from {name}' in capsys.readouterr().out


def test_add_creates_only_global_records_when_asked(book):
    assert cli.add(['--global', f'{ADDRESS}=Known entity wallet']) == 0
    assert list(held(book)) == [(ADDRESS, 'global')]
    assert cli.additions_from([f'{ADDRESS}=X'], 'global') == [
        {'address': ADDRESS, 'scope': 'global', 'tags': ['X'],
         'source': 'agent'}]


def test_add_appends_without_replacing_the_name_the_book_holds(book, capsys):
    cli.add(['--chain', '1', f'{ADDRESS}=Balancer Vault'])
    book.sent.clear()
    assert cli.add(['--chain', '1', f'{ADDRESS}=Something Else']) == 0
    assert held(book)[(ADDRESS, 'eip155:1')]['tags'] == ['Balancer Vault', 'Something Else']
    assert 'added' in capsys.readouterr().out
    assert writes(book) == 1


def test_a_chain_add_creates_a_more_specific_record_beside_a_global_name(book):
    cli.add(['--global', f'{ADDRESS}=Mine'])
    book.sent.clear()
    assert cli.add(['--chain', '1', f'{ADDRESS}=Balancer Vault']) == 0
    assert {(address, scope) for address, scope in held(book)} == {
        (ADDRESS, 'global'), (ADDRESS, 'eip155:1')}
    assert cli.look_up(cli.records_of(*cli.connection()), ADDRESS, '1')[0]['label'] == 'Balancer Vault'
    assert writes(book) == 1


def test_a_chain_name_keeps_precedence_when_a_global_one_is_added(book):
    cli.add(['--chain', '1', f'{ADDRESS}=Balancer Vault'])
    assert cli.add(['--global', f'{ADDRESS}=Known entity wallet']) == 0
    records = held(book)
    assert records[(ADDRESS, 'eip155:1')]['tags'] == ['Balancer Vault']
    assert records[(ADDRESS, 'global')]['tags'] == ['Known entity wallet']
    assert cli.look_up(cli.records_of(*cli.connection()), ADDRESS, '1')[0]['label'] == 'Balancer Vault'


def test_add_retries_only_the_items_not_at_capacity_and_returns_three(book, capsys):
    from oxtagger.data import MAX_TAGS
    # One free slot is not enough for both new names. An existing candidate
    # must be reported as present, not as a capacity omission.
    put(book, [f'Name {i}' for i in range(MAX_TAGS - 1)], scope='eip155:1')
    book.sent.clear()
    assert cli.add(['--chain', '1', f'{ADDRESS}=Name 0', f'{ADDRESS}=New A',
                    f'{ADDRESS}=New B', f'{OTHER}=Payroll']) == 3
    assert {key: record['tags'] for key, record in held(book).items()} == {
        (ADDRESS, 'eip155:1'): [f'Name {i}' for i in range(MAX_TAGS - 1)],
        (OTHER, 'eip155:1'): ['Payroll']}
    printed = capsys.readouterr().out
    assert 'Name 0  already present' in printed
    assert 'New A · New B  not added (tag limit)' in printed
    assert 'Payroll  created' in printed
    # The conflict, then the remainder. One retry, never a loop.
    assert writes(book) == 2


def test_a_repeat_run_changes_nothing(book):
    cli.add(['--chain', '1', f'{ADDRESS}=Balancer Vault', f'{OTHER}=Payroll'])
    before = held(book)
    assert cli.add(['--chain', '1', f'{ADDRESS}=balancer vault', f'{OTHER}=Payroll']) == 0
    assert held(book) == before


@pytest.mark.parametrize(('status', 'uncertain'), [(401, False), (403, False), (409, False),
                                                  (422, False), (429, False), (503, True), (200, True)])
def test_add_distinguishes_a_refusal_from_a_missing_confirmation(book, monkeypatch, capsys, status, uncertain):
    monkeypatch.setattr(cli, 'request', lambda *args, **kwargs: (status, {}))
    assert cli.add(['--json', f'{ADDRESS}=Treasury']) == 2
    result = json.loads(capsys.readouterr().out)
    assert result['unconfirmed'] is uncertain
    assert result['error']


def test_a_reply_that_confirms_nothing_is_not_a_save(book, monkeypatch, capsys):
    """Exit 2 is never a save, and an unconfirmed write is never retried."""
    def unconfirming(url, *, method='GET', token=None, body=None):
        book.sent.append((method, {}))
        return 200, {'results': []}

    monkeypatch.setattr(cli, 'request', unconfirming)
    assert cli.add(['--chain', '1', f'{ADDRESS}=Balancer Vault']) == 2
    assert 'unknown' in capsys.readouterr().err
    assert writes(book) == 1


def test_a_lost_reply_does_not_claim_nothing_was_saved(book, monkeypatch, capsys):
    monkeypatch.setattr(cli, 'request', lambda *a, **k: (_ for _ in ()).throw(
        cli.Unavailable('electro.example could not be reached')))
    assert cli.add(['--chain', '1', f'{ADDRESS}=Balancer Vault']) == 2
    assert 'unknown' in capsys.readouterr().err


def test_add_stops_before_the_request_without_a_token(book, capsys):
    cli.private_link().unlink()
    with pytest.raises(SystemExit) as refused:
        cli.add(['--chain', '1', f'{ADDRESS}=Balancer Vault'])
    assert str(cli.private_link()) in str(refused.value)
    assert writes(book) == 0


def test_add_reports_a_rejected_token_without_the_secret(book, monkeypatch, capsys):
    configure(token='not-the-token'.ljust(43, 'A'))
    assert cli.add(['--chain', '1', f'{ADDRESS}=Balancer Vault']) == 2
    assert held(book) == {}
    printed = capsys.readouterr().err
    assert 'did not accept the token' in printed
    assert 'not-the-token' not in printed


def test_add_sends_a_bearer_header_and_never_an_origin(book):
    cli.add(['--chain', '1', f'{ADDRESS}=Balancer Vault'])
    method, headers = book.sent[-1]
    assert method == 'POST'
    assert headers['Authorization'] == f'Bearer {TOKEN}'
    assert not any(name.lower() == 'origin' for name in headers)


def test_global_signer_updates_preserve_aliases_sources_and_other_scopes(book, capsys):
    wavey = '0x' + 'ef' * 20
    worms = '0x' + '12' * 20
    put(book, ['Muderteeth', 'artist', 'MURDERTEETH'], source='safe:page')
    cli.add(['--global', f'{OTHER}=Murderteeth', f'{wavey}=wavey4'])
    cli.add(['--chain', '1', f'{ADDRESS}=Network name'])
    assert cli.add(['--global', f'{worms}=worms signer']) == 0
    before = held(book)
    book.sent.clear()
    capsys.readouterr()

    names = [f'{ADDRESS}=murderteeth', f'{OTHER}=murderteeth 2', f'{wavey}=wavey4']
    assert cli.rename(['--global', *names, '--json']) == 0
    after = held(book)
    assert after[(ADDRESS, 'global')]['tags'] == ['murderteeth', 'artist']
    assert after[(ADDRESS, 'global')]['source'] == 'safe:page'
    assert after[(OTHER, 'global')]['tags'] == ['murderteeth 2']
    assert after[(OTHER, 'global')]['source'] == before[(OTHER, 'global')]['source']
    for key in [(ADDRESS, 'eip155:1'), (wavey, 'global'), (worms, 'global')]:
        assert after[key] == before[key]
    rows = json.loads(capsys.readouterr().out)['results']
    assert [(r['address'], r['scope'], r['label']) for r in rows] == [
        (ADDRESS, 'global', 'murderteeth'), (OTHER, 'global', 'murderteeth 2'),
        (wavey, 'global', 'wavey4')]
    assert writes(book) == 1
    assert book.sent[-1] == ('PUT', {'Authorization': f'Bearer {TOKEN}'})

    book.sent.clear()
    assert cli.rename(['--global', *names]) == 0
    assert held(book) == after
    assert writes(book) == 0


def test_rename_changes_only_the_explicit_network(book, tmp_path):
    cli.add(['--global', f'{ADDRESS}=Global name'])
    cli.add(['--chain', '10', f'{ADDRESS}=Old network name'])
    before = held(book)[(ADDRESS, 'global')]
    names = tmp_path / 'names.txt'
    names.write_text(f'# correction\n{ADDRESS}=New network name\n')
    assert cli.rename(['--chain', '10', '--file', str(names)]) == 0
    assert held(book)[(ADDRESS, 'global')] == before
    assert held(book)[(ADDRESS, 'eip155:10')]['tags'] == ['New network name']


@pytest.mark.parametrize('named_elsewhere', [False, True])
def test_rename_refuses_missing_records_without_falling_back(book, named_elsewhere):
    cli.add(['--chain', '1', f'{ADDRESS}=Mine'])
    if named_elsewhere:
        cli.add(['--global', f'{OTHER}=Elsewhere'])
    before = held(book)
    book.sent.clear()
    with pytest.raises(SystemExit, match='use add for a new record'):
        cli.rename(['--chain', '1', f'{ADDRESS}=New', f'{OTHER}=New too'])
    assert held(book) == before
    assert writes(book) == 0


def test_rename_rejects_multiple_names_before_reading_the_book(book):
    with pytest.raises(SystemExit, match='one name per address'):
        cli.rename(['--global', f'{ADDRESS}=One', f'{ADDRESS}=Two'])
    assert book.sent == []


def test_a_concurrent_edit_refuses_the_entire_rename_batch(book, monkeypatch, capsys):
    cli.add(['--global', f'{ADDRESS}=One', f'{OTHER}=Two'])
    before = held(book)
    send = cli.request

    def concurrent(url, *, method='GET', **kwargs):
        if method == 'PUT':
            put(book, ['Edited elsewhere'], before[(OTHER, 'global')]['version'], address=OTHER)
        return send(url, method=method, **kwargs)

    monkeypatch.setattr(cli, 'request', concurrent)
    book.sent.clear()
    capsys.readouterr()
    assert cli.rename(['--global', f'{ADDRESS}=New one', f'{OTHER}=New two', '--json']) == 2
    assert held(book)[(ADDRESS, 'global')] == before[(ADDRESS, 'global')]
    assert held(book)[(OTHER, 'global')]['tags'] == ['Edited elsewhere']
    printed = capsys.readouterr()
    assert json.loads(printed.out)['unconfirmed'] is False
    assert json.loads(printed.out)['results'] == []
    assert 'nothing was renamed' in printed.err
    assert writes(book) == 1


@pytest.mark.parametrize('failure', ['lost', 'server_error', 'missing', 'wrong_scope', 'wrong_tags'])
def test_an_unconfirmed_rename_is_not_reported_or_retried(book, monkeypatch, capsys, failure):
    cli.add(['--global', f'{ADDRESS}=Old'])
    send = cli.request

    def unconfirming(url, *, method='GET', **kwargs):
        status, body = send(url, method=method, **kwargs)
        if method == 'PUT':
            if failure == 'lost':
                raise cli.Unavailable('reply lost')
            if failure == 'server_error':
                return 500, {'detail': 'reply failed after commit'}
            if failure == 'missing':
                body = {}
            else:
                key, value = ('scope', 'eip155:1') if failure == 'wrong_scope' else ('tags', ['Other'])
                body['records'][0][key] = value
        return status, body

    monkeypatch.setattr(cli, 'request', unconfirming)
    book.sent.clear()
    capsys.readouterr()
    assert cli.rename(['--global', f'{ADDRESS}=New', '--json']) == 2
    printed = capsys.readouterr()
    assert json.loads(printed.out)['results'] == []
    assert json.loads(printed.out)['unconfirmed'] is True
    assert 'unknown' in printed.err
    assert TOKEN not in printed.out + printed.err
    assert held(book)[(ADDRESS, 'global')]['tags'] == ['New']
    assert writes(book) == 1


def test_rename_needs_a_token_and_a_version_before_writing(book, monkeypatch):
    cli.private_link().unlink()
    with pytest.raises(SystemExit, match='No saved CLI connection'):
        cli.rename(['--global', f'{ADDRESS}=New'])
    assert book.sent == []
    configure()
    monkeypatch.setattr(cli, 'request', lambda url, token: (200, {'records': [
        {'address': ADDRESS, 'scope': 'global', 'tags': ['Old']}]}))
    assert cli.rename(['--global', f'{ADDRESS}=New']) == 2
    assert writes(book) == 0


def test_the_real_transport_sends_bearer_auth_and_no_origin(monkeypatch, capsys):
    """The other credential tests replace `request`; this one runs it, so the
    headers asserted here are the headers that go on the wire."""
    import json as _json
    import threading
    from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

    seen = {}

    class Handler(BaseHTTPRequestHandler):
        def do_POST(self):
            seen['headers'] = dict(self.headers)
            seen['body'] = _json.loads(
                self.rfile.read(int(self.headers['Content-Length'])))
            item = seen['body']['additions'][0]
            payload = _json.dumps({'results': [{
                'address': item['address'], 'scope': item['scope'], 'created': True,
                'added_tags': item['tags'], 'already_present_tags': [],
                'record': {**item, 'version': 'test-version'}}]}).encode()
            self.send_response(200)
            self.send_header('Content-Type', 'application/json')
            self.send_header('Content-Length', str(len(payload)))
            self.end_headers()
            self.wfile.write(payload)

        def log_message(self, *args):
            pass

    httpd = ThreadingHTTPServer(('127.0.0.1', 0), Handler)
    threading.Thread(target=httpd.serve_forever, daemon=True).start()
    try:
        configure(book_url=f'http://127.0.0.1:{httpd.server_address[1]}')
        assert cli.add(['--chain', '1', f'{ADDRESS}=Balancer Vault']) == 0
    finally:
        httpd.shutdown()

    assert seen['headers']['Authorization'] == f'Bearer {TOKEN}'
    assert not any(name.lower() == 'origin' for name in seen['headers'])
    assert seen['headers']['Content-Type'] == 'application/json'
    assert seen['body']['additions'] == [{
        'address': ADDRESS, 'scope': 'eip155:1', 'tags': ['Balancer Vault'],
        'source': 'agent'}]
    # The token appears in no output of its own.
    printed = capsys.readouterr()
    assert TOKEN not in printed.out and TOKEN not in printed.err


@pytest.mark.parametrize('refusal', [b'', b'<html>Authorization required</html>'])
def test_non_json_auth_refusals_preserve_the_status_without_retry(refusal, capsys):
    import threading
    from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

    seen = []

    class Handler(BaseHTTPRequestHandler):
        def refuse(self, status):
            seen.append((self.command, self.path, self.headers.get('Authorization')))
            self.send_response(status)
            self.send_header('Content-Type', 'text/html')
            self.send_header('Content-Length', str(len(refusal)))
            self.end_headers()
            self.wfile.write(refusal)

        def do_GET(self):
            self.refuse(401)

        def do_POST(self):
            self.refuse(403)

        def log_message(self, *args):
            pass

    with ThreadingHTTPServer(('127.0.0.1', 0), Handler) as httpd:
        threading.Thread(target=httpd.serve_forever, daemon=True).start()
        try:
            configure(book_url=f'http://127.0.0.1:{httpd.server_address[1]}')
            assert cli.lookup([ADDRESS]) == 2
            assert '401' in capsys.readouterr().err
            assert cli.add(['--json', f'{ADDRESS}=Treasury']) == 2
        finally:
            httpd.shutdown()
    assert seen == [(method, '/tags', f'Bearer {TOKEN}') for method in ['GET', 'POST']]
    printed = capsys.readouterr()
    assert json.loads(printed.out)['unconfirmed'] is False
    assert '403' in printed.err
    assert TOKEN not in printed.out + printed.err


def test_a_redirect_is_not_followed():
    import threading
    from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

    visited = []

    class Handler(BaseHTTPRequestHandler):
        def do_GET(self):
            visited.append(self.path)
            if self.path == '/tags':
                self.send_response(302)
                self.send_header('Location', '/redirected')
                self.end_headers()
                return
            self.send_response(200)
            self.send_header('Content-Type', 'application/json')
            self.end_headers()
            self.wfile.write(b'{"records": []}')

        def log_message(self, *args):
            pass

    httpd = ThreadingHTTPServer(('127.0.0.1', 0), Handler)
    threading.Thread(target=httpd.serve_forever, daemon=True).start()
    try:
        url = f'http://127.0.0.1:{httpd.server_address[1]}'
        with pytest.raises(cli.Unavailable):
            cli.request(url + '/tags', token=TOKEN)
    finally:
        httpd.shutdown()
    assert visited == ['/tags']


def test_describe_sets_clears_and_preserves_names_sources_and_other_scopes(book, capsys):
    cli.add([f'{ADDRESS}=Token'])
    cli.add([f'{ADDRESS}=Chain wallet', '--chain', '1'])
    original = held(book)[(ADDRESS, 'eip155:1')]
    capsys.readouterr()
    assert cli.describe([ADDRESS, '  Investigated funding role\r\nTentative attribution.  ', '--chain', '1', '--json']) == 0
    result = json.loads(capsys.readouterr().out)['results'][0]
    assert result['description'] == 'Investigated funding role\nTentative attribution.'
    assert result['label'] == original['tags'][0] and result['source'] == original['source']
    assert 'description' not in held(book)[(ADDRESS, 'global')]
    assert cli.lookup([ADDRESS, '--chain', '1', '--json']) == 0
    assert json.loads(capsys.readouterr().out)['results'][0]['description'] == result['description']
    book.sent.clear()
    assert cli.describe([ADDRESS, result['description'], '--chain', '1']) == 0
    assert writes(book) == 0
    assert cli.rename([f'{ADDRESS}=Corrected', '--chain', '1']) == 0
    assert cli.add([f'{ADDRESS}=Alias', '--chain', '1']) == 0
    assert held(book)[(ADDRESS, 'eip155:1')]['description'] == result['description']
    assert cli.describe([ADDRESS, '', '--chain', '1', '--json']) == 0
    assert 'description' not in held(book)[(ADDRESS, 'eip155:1')]


@pytest.mark.parametrize('text', ['x' * 1025, 'bad\x00text', 'bad\ud800text'])
def test_describe_rejects_invalid_text_before_accessing_the_book(book, text):
    with pytest.raises(SystemExit):
        cli.describe([ADDRESS, text])
    assert book.sent == []


def test_describe_requires_the_exact_existing_scope_and_a_version(book, monkeypatch):
    cli.add([f'{ADDRESS}=Wallet'])
    book.sent.clear()
    with pytest.raises(SystemExit, match='not named'):
        cli.describe([ADDRESS, 'Context', '--chain', '1'])
    assert writes(book) == 0
    monkeypatch.setattr(cli, 'request', lambda url, token: (200, {'records': [
        {'address': ADDRESS, 'scope': 'global', 'tags': ['Wallet']}]}))
    assert cli.describe([ADDRESS, 'Context']) == 2
    assert writes(book) == 0


@pytest.mark.parametrize('failure', ['conflict', 'lost', 'missing', 'wrong_description', 'wrong_tags', 'wrong_scope'])
def test_describe_never_confirms_or_retries_an_unsaved_or_different_description(book, monkeypatch, capsys, failure):
    cli.add([f'{ADDRESS}=Wallet'])
    send = cli.request

    def changed_reply(url, *, method='GET', **kwargs):
        if method == 'PUT' and failure == 'conflict':
            return 409, {'detail': 'Saved elsewhere'}
        status, body = send(url, method=method, **kwargs)
        if method == 'PUT':
            if failure == 'lost':
                raise cli.Unavailable('reply lost')
            if failure == 'missing':
                return status, {}
            field, value = {'wrong_description': ('description', 'Other'),
                            'wrong_tags': ('tags', ['Other']), 'wrong_scope': ('scope', 'eip155:1')}[failure]
            body['records'][0][field] = value
        return status, body

    monkeypatch.setattr(cli, 'request', changed_reply)
    book.sent.clear()
    capsys.readouterr()
    assert cli.describe([ADDRESS, 'Context', '--json']) == 2
    answer = capsys.readouterr()
    result = json.loads(answer.out)
    assert result['results'] == []
    assert result['unconfirmed'] is (failure != 'conflict')
    assert writes(book) == (0 if failure == 'conflict' else 1)
    assert TOKEN not in answer.out + answer.err
